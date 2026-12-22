// dsh-ark-usage — browser half.
//
// 两个入口：
//   1. 侧边栏底部的小卡片（sidebar.footer.action）—— 三行进度条。
//   2. 右下角的「小火山挂件」—— 仿小鲸鱼记账挂件的形态：一个常驻的圆角挂件，
//      点一下展开成一张用量气泡卡，可以拖动、位置记在 localStorage。
//
// 数据都来自宿主路由 GET /api/ark-usage（见 lib/index.js）。
// 只用 `--dsw-*` 主题变量并带兜底值，跟随明暗主题；失败时说明原因，不显示 0%。
window.__ModuleLoader__.load({
	id: "dsh-ark-usage",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		const react = require("react");
		const { useState, useEffect, useRef, useCallback } = react;
		const h = react.createElement;

		const USAGE_PATH = "/api/ark-usage";
		const POLL_MS = 30 * 1000;

		const COLORS = {
			ok: "var(--dsw-color-success, #2ea043)",
			warn: "var(--dsw-color-warning, #d29922)",
			hot: "var(--dsw-color-danger, #f85149)",
			track: "var(--dsw-border-muted, rgba(127,127,127,.25))",
			text: "var(--dsw-text-secondary, rgba(127,127,127,.9))",
			strong: "var(--dsw-text-primary, inherit)",
			surface: "var(--dsw-surface-2, rgba(127,127,127,.07))",
			border: "var(--dsw-border-default, rgba(127,127,127,.22))",
		};

		function clampPercent(value) {
			if (typeof value !== "number" || !isFinite(value)) return 0;
			return Math.max(0, Math.min(100, Math.round(value * 10) / 10));
		}

		function fillColor(percent) {
			if (percent >= 95) return COLORS.hot;
			if (percent >= 80) return COLORS.warn;
			return COLORS.ok;
		}

		/** WorkBuddy 积分数字：去掉多余小数，加千分位。 */
		function fmtCredits(n) {
			const v = Number(n);
			if (!isFinite(v)) return "—";
			return Math.round(v).toLocaleString("zh-CN");
		}

		/** 积分汇总：优先用选中的那个账号；没有再退到合计。 */
		function wbHeadline(wb) {
			if (!wb || wb.ok !== true) return null;
			const accounts = Array.isArray(wb.accounts) ? wb.accounts : [];
			const sel = accounts.find((a) => a && a.selected) || null;
			const credits = sel && typeof sel.credits === "number" ? sel.credits
				: (typeof wb.selectedCredits === "number" ? wb.selectedCredits : wb.total);
			const name = (sel && sel.accountName) || wb.selected || "";
			return { credited: typeof credits === "number" && isFinite(credits), credits: credits, name };
		}

		/** 结果 = 已用比例 ÷ 已花积分，回答「照这个速度还能用多久」。 */
		function wbRunout(usedPercent, spent) {
			const used = Number(usedPercent);
			const cost = Number(spent);
			if (!isFinite(used) || used <= 0 || !isFinite(cost) || cost <= 0) return null;
			const rate = used / 100 / cost;
			const remain = (100 - used) / 100 / rate;
			if (!isFinite(remain) || remain <= 0) return null;
			return Math.round(remain);
		}
		/** "2026-10-30T02:46:29+08:00" → "10-30 02:46"；解析不了就返回空串。 */
		function resetText(iso) {
			if (typeof iso !== "string" || iso === "") return "";
			const d = new Date(iso);
			if (isNaN(d.getTime())) return "";
			const p = (n) => String(n).padStart(2, "0");
			return p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
		}

		function shortReset(iso) {
			const full = resetText(iso);
			return full ? full.slice(6) : "";
		}

		/** 12345 → "1.2 万"；123456789 → "1.23 亿"。 */
		function fmtTokens(value) {
			const n = Number(value) || 0;
			if (n <= 0) return "0";
			if (n >= 1e8) return (n / 1e8).toFixed(2) + " 亿";
			if (n >= 1e4) return (n / 1e4).toFixed(1) + " 万";
			return String(Math.round(n));
		}

		function bar(percent) {
			const width = clampPercent(percent);
			return h("div", {
				style: {
					flex: "1",
					height: "4px",
					minWidth: "28px",
					borderRadius: "2px",
					background: COLORS.track,
					overflow: "hidden",
				},
			}, h("div", {
				style: {
					width: width + "%",
					height: "100%",
					borderRadius: "2px",
					background: fillColor(width),
					transition: "width .4s ease",
				},
			}));
		}

		function row(w, idx) {
			const percent = clampPercent(w.percent);
			const reset = resetText(w.resetsAt);
			return h("div", {
				key: (w.key || "w") + "-" + idx,
				title: reset ? w.label + " 已用 " + percent + "% · " + reset + " 重置" : w.label + " 已用 " + percent + "%",
				style: { display: "flex", alignItems: "center", gap: "6px", lineHeight: "16px" },
			},
				h("span", { style: { width: "44px", flex: "0 0 auto", color: COLORS.text, fontSize: "10px" } }, w.label),
				bar(percent),
				h("span", {
					style: {
						width: "38px",
						flex: "0 0 auto",
						textAlign: "right",
						fontSize: "10px",
						color: percent >= 80 ? fillColor(percent) : COLORS.text,
						fontVariantNumeric: "tabular-nums",
					},
				}, percent + "%"),
			);
		}

		function useUsage() {
			const [data, setData] = useState(null);
			const [error, setError] = useState("");
			const [busy, setBusy] = useState(false);
			const mounted = useRef(true);
			const seq = useRef(0);

			const load = useCallback(async () => {
				const my = ++seq.current;
				setBusy(true);
				try {
					const res = await fetch(USAGE_PATH, { cache: "no-store" });
					let body = null;
					try { body = await res.json(); } catch { body = null; }
					if (!mounted.current || my !== seq.current) return;
					if (!res.ok || !body || body.ok !== true) {
						setError(body && typeof body.message === "string" ? body.message : "刷新失败");
						return;
					}
					setData(body);
					setError("");
				} catch {
					if (mounted.current && my === seq.current) setError("刷新失败，检查 arkcli 是否可用");
				} finally {
					if (mounted.current && my === seq.current) setBusy(false);
				}
			}, []);

			useEffect(() => {
				mounted.current = true;
				load();
				const timer = setInterval(load, POLL_MS);
				return () => {
					mounted.current = false;
					clearInterval(timer);
				};
			}, [load]);

			return { data, error, busy, load };
		}

		function UsageCard(props) {
			const wide = !!props.wide;
			const { data, error, busy, load } = useUsage();

			if (!wide) {
				return h("div", {
					title: data && data.windows && data.windows.length
						? data.windows.map((w) => w.label + " " + clampPercent(w.percent) + "%").join(" · ")
						: (error || "火山用量"),
					onClick: load,
					style: {
						width: "28px", height: "28px", display: "flex", alignItems: "center", justifyContent: "center",
						borderRadius: "6px", cursor: "pointer", fontSize: "11px", color: COLORS.text,
						background: COLORS.surface, border: "1px solid " + COLORS.border,
					},
				}, "火");
			}

			const windows = data && Array.isArray(data.windows) ? data.windows : [];
			const wb = wbHeadline(data && data.workbuddy);
			const edition = data && data.plan && data.plan.edition ? String(data.plan.edition) : "";
			const head = h("div", {
				style: { display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "4px" },
			},
				h("span", { style: { fontSize: "11px", fontWeight: "600", color: COLORS.strong } }, "火山" + (edition ? " · " + edition : "")),
				h("span", { style: { fontSize: "10px", color: COLORS.text, opacity: busy ? 0.4 : 0.85 } }, busy ? "刷新中" : "点击刷新"),
			);

			const body = error
				? h("div", { style: { fontSize: "10px", color: COLORS.hot, lineHeight: "14px" } }, error)
				: windows.length === 0
					? h("div", { style: { fontSize: "10px", color: COLORS.text } }, "还没有数据")
					: h("div", { style: { display: "flex", flexDirection: "column", gap: "2px" } }, windows.map(row));

			const wbRow = wb === null
				? h("div", { style: { fontSize: "10px", color: COLORS.text, lineHeight: "14px", marginTop: "4px" } },
					"WorkBuddy 积分暂时读不到")
				: h("div", { style: { display: "flex", alignItems: "baseline", justifyContent: "space-between", marginTop: "4px", lineHeight: "14px" } },
					h("span", { style: { fontSize: "10px", color: COLORS.text } }, "WorkBuddy" + (wb.name ? " · " + wb.name : "")),
					h("span", { style: { fontSize: "12px", fontWeight: "600", color: COLORS.strong } },
						wb.credited ? fmtCredits(wb.credits) + " 积分" : "—"));

			return h("div", {
				onClick: load,
				style: {
					padding: "6px 8px", borderRadius: "8px", cursor: "pointer",
					background: COLORS.surface, border: "1px solid " + COLORS.border,
				},
			}, head, body, wbRow);
		}

		// ---- 右下角挂件（原生 DOM，不依赖 react-dom） --------------------
		const WIDGET_ID = "dsh-ark-usage-widget";
		const WHALE_SRC = "data:image/png;base64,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";

		const POS_KEY = "dsh-ark-usage-widget-pos-v2";
		const MODE_KEY = "dsh-ark-usage-widget-mode";

		function readPos() {
			try {
				const raw = window.localStorage.getItem(POS_KEY);
				if (!raw) return null;
				const p = JSON.parse(raw);
				if (typeof p.right === "number" && typeof p.bottom === "number") return p;
			} catch {}
			return null;
		}

		function writePos(p) {
			try { window.localStorage.setItem(POS_KEY, JSON.stringify(p)); } catch {}
		}

		function el(tag, css, text) {
			const n = document.createElement(tag);
			if (css) n.style.cssText = css;
			if (text != null) n.textContent = text;
			return n;
		}

		function injectStyle() {
			if (typeof document === "undefined") return;
			if (document.getElementById(WIDGET_ID + "-style")) return;
			const s = document.createElement("style");
			s.id = WIDGET_ID + "-style";
			s.textContent = "@keyframes arkWhaleFloat{0%,100%{transform:translateY(0)}50%{transform:translateY(-3px)}}";
			document.head.appendChild(s);
		}

		function mountWidget() {
			if (typeof document === "undefined" || !document.body) return;
			if (document.getElementById(WIDGET_ID)) return;
			injectStyle();

			const saved = readPos() || { right: 20, bottom: 188 };
			// 旧坐标可能来自更大的窗口/更小的缩放；先夹回当前视口，不然会跑到屏幕外。
			const pos = {
				right: Math.max(6, Math.min(Number(saved.right) || 20, (window.innerWidth || 1440) - 74)),
				bottom: Math.max(6, Math.min(Number(saved.bottom) || 188, (window.innerHeight || 900) - 74)),
			};

			const root = el("div", [
				"position:fixed",
				"right:" + pos.right + "px",
				"bottom:" + pos.bottom + "px",
				"z-index:2147483000",
				"display:flex",
				"flex-direction:column",
				"align-items:flex-end",
				"gap:8px",
				"user-select:none",
				"-webkit-user-select:none",
				"font-family:inherit",
			].join(";"));
			root.id = WIDGET_ID;

			// 气泡卡
			const bubble = el("div", [
				"display:none",
				"position:relative",
				"width:214px",
				"padding:10px 12px",
				"border-radius:14px",
				"background:var(--dsw-surface-1, rgba(28,28,30,.92))",
				"color:var(--dsw-text-primary, inherit)",
				"border:1px solid var(--dsw-border-default, rgba(127,127,127,.28))",
				"box-shadow:0 10px 30px rgba(0,0,0,.28)",
				"backdrop-filter:blur(10px)",
				"font-size:11px",
				"line-height:1.5",
				"cursor:default",
			].join(";"));

			const title = el("div", "display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;", "");
			// 火山 / WorkBuddy 切换页签
			const tabs = el("div", "display:flex;align-items:center;gap:4px;", "");
			const tabBase = "font-size:10px;padding:1px 6px;border-radius:6px;cursor:pointer;";
			const tabArk = el("span", tabBase, "火山");
			const tabWb = el("span", tabBase, "WB");
			tabArk.style.cursor = "pointer";
			tabWb.style.cursor = "pointer";
			tabs.appendChild(tabArk);
			tabs.appendChild(tabWb);
			const titleRight = el("span", "font-size:10px;opacity:.55;", "刷新");
			titleRight.style.cursor = "pointer";
			title.appendChild(tabs);
			title.appendChild(titleRight);
			bubble.appendChild(title);

			const body = el("div", "", "");
			bubble.appendChild(body);

			const foot = el("div", "margin-top:8px;padding-top:6px;border-top:1px solid var(--dsw-border-muted, rgba(127,127,127,.18));font-size:10px;opacity:.5;", "");
			bubble.appendChild(foot);

			// 气泡尾巴，指向小鲸鱼
			const tail = el("div", [
				"position:absolute",
				"right:16px",
				"bottom:-6px",
				"width:12px",
				"height:12px",
				"background:var(--dsw-surface-1, rgba(28,28,30,.92))",
				"border-right:1px solid var(--dsw-border-default, rgba(127,127,127,.28))",
				"border-bottom:1px solid var(--dsw-border-default, rgba(127,127,127,.28))",
				"transform:rotate(45deg)",
			].join(";"));
			bubble.appendChild(tail);


			// 挂件本体：小鲸鱼（图片内嵌，避免找不到资源）
			const avatar = el("div", [
				"width:68px",
				"height:68px",
				"cursor:pointer",
				"position:relative",
				"transition:transform .18s ease",
				"filter:drop-shadow(0 8px 16px rgba(18,44,100,.35))",
				"animation:arkWhaleFloat 3.8s ease-in-out infinite",
			].join(";"));
			const whaleImg = document.createElement("img");
			whaleImg.src = WHALE_SRC;
			whaleImg.alt = "火山用量";
			whaleImg.draggable = false;
			whaleImg.style.cssText = "width:100%;height:100%;display:block;object-fit:contain;pointer-events:none;user-select:none;-webkit-user-drag:none;";
			avatar.appendChild(whaleImg);

			// 挂件上的角标百分比
			const badge = el("span", [
				"position:absolute",
				"right:-4px",
				"top:-4px",
				"min-width:20px",
				"height:16px",
				"padding:0 4px",
				"border-radius:8px",
				"background:var(--dsw-surface-1, #1c1c1e)",
				"color:var(--dsw-text-primary, #fff)",
				"border:1px solid var(--dsw-border-default, rgba(127,127,127,.3))",
				"font-size:9px",
				"line-height:16px",
				"text-align:center",
				"font-variant-numeric:tabular-nums",
				"opacity:0",
			].join(";"), "");
			avatar.appendChild(badge);

			root.appendChild(bubble);
			root.appendChild(avatar);

			let open = false;
			let lastData = null;
			let lastError = "";
			let mode = "ark";
			try {
				const savedMode = window.localStorage.getItem(MODE_KEY);
				if (savedMode === "wb" || savedMode === "ark") mode = savedMode;
			} catch {}

			function paint() {
				for (const pair of [[tabArk, mode === "ark"], [tabWb, mode === "wb"]]) {
					pair[0].style.background = pair[1] ? "var(--dsw-border-muted, rgba(127,127,127,.25))" : "transparent";
					pair[0].style.opacity = pair[1] ? "1" : ".55";
					pair[0].style.fontWeight = pair[1] ? "600" : "500";
				}
				body.textContent = "";
				if (lastError) {
					const e = el("div", "color:var(--dsw-color-danger,#f85149);font-size:10px;line-height:1.45;", lastError);
					body.appendChild(e);
					badge.style.opacity = "0";
					return;
				}
				if (mode === "wb") {
					const raw = lastData && lastData.workbuddy ? lastData.workbuddy : null;
					const wb = wbHeadline(raw);
					if (!wb) {
						body.appendChild(el("div", "opacity:.6;font-size:10px;", (raw && raw.message) ? String(raw.message) : "WorkBuddy 积分暂时读不到"));
						badge.style.opacity = "0";
					} else {
						const head = el("div", "display:flex;align-items:baseline;justify-content:space-between;gap:10px;margin:2px 0 6px;");
						head.appendChild(el("span", "font-size:10px;opacity:.6;", wb.name || "WorkBuddy"));
						head.appendChild(el("span", "font-size:16px;font-weight:600;font-variant-numeric:tabular-nums;", wb.credited ? fmtCredits(wb.credits) + " 积分" : "—"));
						body.appendChild(head);
						const accounts = raw && Array.isArray(raw.accounts) ? raw.accounts : [];
						const sel = accounts.find((a) => a && a.selected) || accounts[0] || null;
						if (sel && sel.nextExpiry && sel.nextExpiry.at) {
							const amt = Number(sel.nextExpiry.amount);
							const line = "下次过期 " + resetText(sel.nextExpiry.at) + (isFinite(amt) ? " · " + fmtCredits(amt) + " 积分" : "");
							body.appendChild(el("div", "font-size:10px;opacity:.55;margin:3px 0;", line));
						}
						if (sel && typeof sel.expiringSoon === "number" && sel.expiringSoon > 0) {
							body.appendChild(el("div", "font-size:10px;opacity:.55;margin:3px 0;", "临近过期 " + fmtCredits(sel.expiringSoon) + " 积分"));
						}
						for (const a of accounts) {
							if (a === sel) continue;
							const row = el("div", "display:flex;align-items:center;justify-content:space-between;gap:10px;margin:4px 0;");
							row.appendChild(el("span", "flex:0 0 auto;opacity:.55;font-size:10px;", a.accountName || a.id || "账号"));
							row.appendChild(el("span", "font-size:10px;font-variant-numeric:tabular-nums;", fmtCredits(a.credits) + " 积分"));
							body.appendChild(row);
						}
						if (typeof raw.total === "number" && accounts.length > 1) {
							body.appendChild(el("div", "margin-top:6px;font-size:9px;opacity:.4;", "合计 " + fmtCredits(raw.total) + " 积分"));
						}
						badge.textContent = "WB";
						badge.style.opacity = "1";
						badge.style.color = "var(--dsw-text-primary, #fff)";
					}
					foot.textContent = "每 30 秒自动刷新 · 积分来自 WorkBuddy";
					return;
				}
				const windows = lastData && Array.isArray(lastData.windows) ? lastData.windows : [];
				if (!windows.length) {
					body.appendChild(el("div", "opacity:.6;font-size:10px;", "还没有数据"));
				}
				for (const w of windows) {
					const percent = clampPercent(w.percent);
					const line = el("div", "display:flex;align-items:center;gap:8px;margin:5px 0;");
					line.appendChild(el("span", "width:46px;flex:0 0 auto;opacity:.62;font-size:10px;", w.label));
					const track = el("div", "flex:1;height:5px;border-radius:3px;background:var(--dsw-border-muted,rgba(127,127,127,.25));overflow:hidden;");
					const fillEl = el("div", "height:100%;border-radius:3px;transition:width .45s ease;");
					fillEl.style.width = percent + "%";
					fillEl.style.background = fillColor(percent);
					track.appendChild(fillEl);
					line.appendChild(track);
					const val = el("span", "width:40px;flex:0 0 auto;text-align:right;font-variant-numeric:tabular-nums;font-size:10px;", percent + "%");
					if (percent >= 80) val.style.color = fillColor(percent);
					line.appendChild(val);
					body.appendChild(line);

					const reset = shortReset(w.resetsAt);
					if (reset) {
						const sub = el("div", "font-size:9px;opacity:.4;margin:-3px 0 4px 54px;", reset + " 重置");
						body.appendChild(sub);
					}
				}

				const session = windows.find((w) => w.key === "session");
				if (session) {
					badge.textContent = clampPercent(session.percent) + "%";
					badge.style.opacity = "1";
					badge.style.color = clampPercent(session.percent) >= 80 ? fillColor(clampPercent(session.percent)) : "var(--dsw-text-primary, #fff)";
				} else {
					badge.style.opacity = "0";
				}

				// 记账：token 换成人民币（本机账本，估的是本机会话的消耗）
				const spend = lastData && lastData.spend ? lastData.spend : null;
				if (spend) {
					body.appendChild(el(
						"div",
						"margin:10px -2px 8px;border-top:1px solid var(--dsw-border-muted, rgba(127,127,127,.18));",
					));
					const money = (n) => "¥" + (Number(n) || 0).toFixed(2);
					const t = spend.tokens || {};
					const rows = [
						["今日", money(spend.today) + " · " + fmtTokens(t.today)],
						["近 7 天", money(spend.week)],
						["本月", money(spend.month)],
						["累计", money(spend.total) + " · " + (spend.rounds || 0) + " 轮"],
					];
					if (spend.balance !== null && spend.balance !== undefined) {
						rows.push(["钱包余额", money(spend.balance)]);
					}
					for (const pair of rows) {
						const row = el("div", "display:flex;align-items:center;justify-content:space-between;gap:10px;margin:4px 0;");
						row.appendChild(el("span", "flex:0 0 auto;opacity:.55;font-size:10px;", pair[0]));
						row.appendChild(el("span", "font-size:10px;font-variant-numeric:tabular-nums;", pair[1]));
						body.appendChild(row);
					}
					if (spend.total > 0) {
						body.appendChild(el("div", "margin-top:5px;font-size:9px;opacity:.4;", "累计 token " + fmtTokens(t.total)));
					}
				}

				const plan = lastData && lastData.plan ? lastData.plan : null;
				tabArk.textContent = "火山" + (plan && plan.edition ? " · " + String(plan.edition) : "");
				foot.textContent = "每 30 秒自动刷新 · 记账读本机账本";
			}
			let seq = 0;
			async function load() {
				const my = ++seq;
				titleRight.textContent = "刷新中";
				try {
					const res = await fetch(USAGE_PATH, { cache: "no-store" });
					let payload = null;
					try { payload = await res.json(); } catch { payload = null; }
					if (my !== seq) return;
					if (!res.ok || !payload || payload.ok !== true) {
						lastError = (payload && typeof payload.message === "string") ? payload.message : "刷新失败";
					} else {
						lastData = payload;
						lastError = "";
					}
				} catch {
					if (my === seq) lastError = "连不上宿主路由，检查 arkcli";
				}
				titleRight.textContent = "刷新";
				if (my === seq) paint();
			}

			function setMode(next) {
				mode = next === "wb" ? "wb" : "ark";
				try { window.localStorage.setItem(MODE_KEY, mode); } catch {}
				paint();
			}
			tabArk.addEventListener("click", (ev) => { ev.stopPropagation(); setMode("ark"); });
			tabWb.addEventListener("click", (ev) => { ev.stopPropagation(); setMode("wb"); });

			function toggle(next) {
				open = typeof next === "boolean" ? next : !open;
				bubble.style.display = open ? "block" : "none";
				if (open) load();
			}

			avatar.addEventListener("click", () => {
				if (moved) return;
				toggle();
			});
			titleRight.addEventListener("click", (ev) => {
				ev.stopPropagation();
				load();
			});
			avatar.addEventListener("mouseenter", () => {
				avatar.style.transform = "translateY(-1px) scale(1.04)";
			});
			avatar.addEventListener("mouseleave", () => {
				avatar.style.transform = "";
			});

			// 拖动（按住挂件本体移动；松手落在右下角坐标系里）
			let dragging = false;
			let moved = false;
			let startX = 0, startY = 0, startRight = 0, startBottom = 0;

			avatar.addEventListener("pointerdown", (ev) => {
				if (ev.button !== 0) return;
				dragging = true;
				moved = false;
				startX = ev.clientX;
				startY = ev.clientY;
				startRight = parseFloat(root.style.right) || pos.right;
				startBottom = parseFloat(root.style.bottom) || pos.bottom;
				avatar.setPointerCapture && avatar.setPointerCapture(ev.pointerId);
			});

			window.addEventListener("pointermove", (ev) => {
				if (!dragging) return;
				const dx = ev.clientX - startX;
				const dy = ev.clientY - startY;
				if (Math.abs(dx) + Math.abs(dy) > 4) moved = true;
				if (!moved) return;
				const right = Math.max(6, Math.min(window.innerWidth - 70, startRight - dx));
				const bottom = Math.max(6, Math.min(window.innerHeight - 70, startBottom - dy));
				root.style.right = right + "px";
				root.style.bottom = bottom + "px";
			});

			window.addEventListener("pointerup", () => {
				if (!dragging) return;
				dragging = false;
				if (moved) {
					const p = { right: parseFloat(root.style.right) || pos.right, bottom: parseFloat(root.style.bottom) || pos.bottom };
					writePos(p);
					setTimeout(() => { moved = false; }, 0);
				}
			});

			// 挂到 <html> 上：桌面端缩放如果落在 body 上，fixed 会跟着跑，缩小时就飘出屏幕。
			// 主题变量从 body 抄过来，搬出去也不丢明暗配色。
			try {
				const cs = getComputedStyle(document.body);
				for (const name of [
					"--dsw-surface-1", "--dsw-surface-2", "--dsw-text-primary", "--dsw-text-secondary",
					"--dsw-border-default", "--dsw-border-muted", "--dsw-color-success", "--dsw-color-warning",
					"--dsw-color-danger",
				]) {
					const v = cs.getPropertyValue(name);
					if (v) root.style.setProperty(name, v.trim());
				}
			} catch {}
			document.documentElement.appendChild(root);
			window.__dshArkUsageWidget = { root, load, toggle };

			// 窗口缩小 / 页面缩放后，把挂件重新夹回可视区（之前存的是大窗口下的坐标）。
			window.addEventListener("resize", () => {
				const w = window.innerWidth || 1440;
				const h = window.innerHeight || 900;
				const r = Math.max(6, Math.min(parseFloat(root.style.right) || pos.right, w - 74));
				const b = Math.max(6, Math.min(parseFloat(root.style.bottom) || pos.bottom, h - 74));
				root.style.right = r + "px";
				root.style.bottom = b + "px";
			});

			load();
			setInterval(load, POLL_MS);
		}

		// ---- 插件页「配置」面板 --------------------------------------------
		// 插件页里点 dsh-ark-usage 卡片时渲染这里；数据与右下角挂件同源（GET /api/ark-usage）。

		const BUTTON_STYLE = {
			appearance: "none",
			border: "1px solid " + COLORS.border,
			background: COLORS.surface,
			color: COLORS.strong,
			borderRadius: 8,
			padding: "6px 14px",
			fontSize: 13,
			cursor: "pointer",
			fontFamily: "inherit",
		};

		function fmtPercentText(value) {
			const pct = clampPercent(value);
			return typeof value === "number" && isFinite(value) ? pct + "%" : "—";
		}

		function fmtResetText(iso) {
			if (!iso) return "";
			const t = Date.parse(iso);
			if (!isFinite(t)) return "";
			const d = new Date(t);
			const pad = (n) => String(n).padStart(2, "0");
			return pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes()) + " 重置";
		}

		function UsageBar(props) {
			const pct = typeof props.percent === "number" && isFinite(props.percent) ? props.percent : null;
			const width = pct == null ? 0 : Math.max(1.5, Math.min(100, pct));
			const color = pct == null ? COLORS.track : fillColor(pct);
			return h(
				"div",
				{ style: { marginBottom: 16 } },
				h(
					"div",
					{ style: { display: "flex", justifyContent: "space-between", fontSize: 12, color: COLORS.text } },
					h("span", null, props.label || ""),
					h("span", { style: { color: COLORS.strong, fontVariantNumeric: "tabular-nums" } }, fmtPercentText(pct)),
				),
				h(
					"div",
					{ style: { height: 6, borderRadius: 3, background: COLORS.track, overflow: "hidden", marginTop: 6 } },
					h("div", { style: { width: width + "%", height: "100%", background: color, borderRadius: 3 } }),
				),
				props.resetsAt
					? h("div", { style: { fontSize: 11, color: COLORS.text, marginTop: 4 } }, fmtResetText(props.resetsAt))
					: null,
			);
		}

		const P = {
			text: "#a8bccf",
			strong: "#eaf2f9",
			border: "rgba(255,255,255,.14)",
			surface: "rgba(255,255,255,.055)",
			ok: "#4cc46a",
			warn: "#e3b341",
			hot: "#ff8b8b",
		};

		function ConfigPanel() {
			const [data, setData] = useState(null);
			const [error, setError] = useState("");
			const [busy, setBusy] = useState(false);
			const [mode, setMode] = useState("ark");

			const load = useCallback(async () => {
				setBusy(true);
				try {
					const res = await fetch(USAGE_PATH, { cache: "no-store" });
					const json = await res.json();
					if (!res.ok || json?.ok === false) setError(json?.error || "HTTP " + res.status);
					else setError("");
					setData(json);
				} catch (e) {
					setError(String((e && e.message) || e));
				} finally {
					setBusy(false);
				}
			}, []);

			useEffect(() => {
				load();
			}, [load]);

			const plan = data?.plan || null;
			const windows = Array.isArray(data?.windows) ? data.windows : [];
			const spend = data?.spend || null;
			const wbRaw = data?.workbuddy || null;
			const wb = wbHeadline(wbRaw);
			const subtitle = plan ? [plan.product, plan.edition, plan.account].filter(Boolean).join(" · ") : "读不到套餐信息";

			const tabBtn = (key, label) =>
				h("button", {
					type: "button",
					onClick: () => setMode(key),
					style: {
						appearance: "none",
						border: "1px solid " + (mode === key ? COLORS.strong : P.border),
						background: mode === key ? P.surface : "transparent",
						color: mode === key ? P.strong : P.text,
						borderRadius: 8,
						padding: "4px 12px",
						fontSize: 12,
						cursor: "pointer",
						fontFamily: "inherit",
						fontWeight: mode === key ? 600 : 400,
					},
				}, label);

			const arkView = h(
				"div",
				null,
				windows.length
					? windows.map((w) =>
							h(UsageBar, { key: w.key || w.label, label: w.label || w.key, percent: w.percent, resetsAt: w.resetsAt }),
						)
					: h("div", { style: { color: P.text, marginBottom: 14 } }, busy ? "读取中…" : "没有可显示的配额窗口"),
				spend
					? h(
							"div",
							{
								style: {
									borderTop: "1px solid " + P.border,
									paddingTop: 12,
									marginTop: 2,
									fontSize: 12,
									color: P.text,
									lineHeight: 1.9,
								},
							},
							h("div", null, "今天 ¥" + spend.today + " · 近七天 ¥" + spend.week + " · 本月 ¥" + spend.month + " · 累计 ¥" + spend.total),
							h("div", null, "token：今天 " + (spend.tokens?.today ?? 0) + " · 全部 " + (spend.tokens?.total ?? 0)),
						)
					: null,
			);

			const wbAccounts = wbRaw && Array.isArray(wbRaw.accounts) ? wbRaw.accounts : [];
			const wbView = !wb
				? h("div", { style: { color: P.text, marginBottom: 14, lineHeight: 1.8 } },
					(wbRaw && wbRaw.message) ? String(wbRaw.message) : "读不到 WorkBuddy 积分（没装 dsh-connect-workbuddy 或没登录）")
				: h(
						"div",
						{ style: { lineHeight: 1.9 } },
						h(
							"div",
							{ style: { display: "flex", alignItems: "baseline", justifyContent: "space-between", marginBottom: 8 } },
							h("span", { style: { fontSize: 12, color: P.text } }, wb.name || "WorkBuddy"),
							h("span", { style: { fontSize: 24, fontWeight: 600, color: P.strong, fontVariantNumeric: "tabular-nums" } },
								wb.credited ? fmtCredits(wb.credits) + " 积分" : "—"),
						),
						wbAccounts.map((a) =>
							h(
								"div",
								{ key: a.id || a.accountName || "acct", style: { display: "flex", justifyContent: "space-between", fontSize: 12, color: P.text, marginBottom: 4 } },
								h("span", null, (a.accountName || a.id || "账号") + (a.selected ? "（当前）" : "")),
								h("span", { style: { color: P.strong, fontVariantNumeric: "tabular-nums" } }, fmtCredits(a.credits) + " 积分"),
							),
						),
						wbAccounts.some((a) => a && a.nextExpiry && a.nextExpiry.at)
							? h("div", { style: { fontSize: 11, color: P.text, marginTop: 6 } },
								wbAccounts.filter((a) => a && a.nextExpiry && a.nextExpiry.at).map((a) =>
									(a.accountName || "账号") + " 下次过期 " + resetText(a.nextExpiry.at) + (isFinite(Number(a.nextExpiry.amount)) ? " · " + fmtCredits(a.nextExpiry.amount) + " 积分" : "") + "；",
								).join(" "))
							: null,
						wbAccounts.some((a) => a && typeof a.expiringSoon === "number" && a.expiringSoon > 0)
							? h("div", { style: { fontSize: 11, color: P.warn, marginTop: 4 } },
								wbAccounts.filter((a) => a && typeof a.expiringSoon === "number" && a.expiringSoon > 0).map((a) =>
									(a.accountName || "账号") + " 临近过期 " + fmtCredits(a.expiringSoon) + " 积分；",
								).join(" "))
							: null,
						wbRaw && typeof wbRaw.total === "number" && wbAccounts.length > 1
							? h("div", { style: { fontSize: 11, color: P.text, marginTop: 6 } }, "合计 " + fmtCredits(wbRaw.total) + " 积分")
							: null,
					);

			return h(
				"div",
				{ style: { padding: "20px 22px", maxWidth: 560, fontSize: 13, color: P.strong } },
				h(
					"div",
					{ style: { display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 4 } },
					h("div", { style: { fontSize: 15, fontWeight: 600 } }, mode === "wb" ? "WorkBuddy" : "火山方舟 · Coding Plan"),
					h("div", { style: { display: "flex", gap: 6 } }, tabBtn("ark", "火山"), tabBtn("wb", "WB")),
				),
				h("div", { style: { fontSize: 12, color: P.text, marginBottom: 18 } }, mode === "wb" ? "WorkBuddy 账号积分" : subtitle),
				error ? h("div", { style: { color: P.hot, marginBottom: 14, lineHeight: 1.6 } }, "读不到用量：" + error) : null,
				mode === "wb" ? wbView : arkView,
				h(
					"div",
					{ style: { display: "flex", alignItems: "center", gap: 12, marginTop: 18 } },
					h("button", { type: "button", onClick: load, disabled: busy, style: BUTTON_STYLE }, busy ? "刷新中…" : "刷新"),
					h(
						"span",
						{ style: { fontSize: 11, color: P.text } },
						data?.fetchedAt ? "更新于 " + new Date(data.fetchedAt).toLocaleTimeString() : "",
					),
				),
			);
		}
		// ---- client plugin body -----------------------------------------
		const inject = ["slots"];

		function ensureMount(tries) {
			if (typeof document === "undefined") return;
			if (document.getElementById(WIDGET_ID)) return;
			if (!document.body) {
				if (tries > 0) setTimeout(() => ensureMount(tries - 1), 400);
				return;
			}
			mountWidget();
		}

		function apply(ctx) {
			// 2026-12-22：右下角挂件与额度已并入 dsh-api-switch 的「模型开关」面板，
			// 这里不再挂第二个挂件，只保留插件页「配置」面板。
			if (typeof document !== "undefined") {
				const old = document.getElementById(WIDGET_ID);
				if (old) old.remove();
			}
			if (ctx && ctx.slots && typeof ctx.slots.inject === "function") {
				ctx.slots.inject("plugins.bundle.config", function () {
					return ctx.slots.register({ name: "plugins.bundle.config", key: "dsh-ark-usage" }, function () {
						return h(ConfigPanel, null);
					});
				});
			}
		}

		exports.apply = apply;
		exports.inject = inject;
		exports.__internals = { clampPercent, resetText, mountWidget, ensureMount };
		return module.exports;
	},
});
