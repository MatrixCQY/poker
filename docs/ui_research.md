# 牌桌 UI 多端适配调研（网页 / 手机网页 / Capacitor / Tauri）

> 调研日期：2026-11-13。方法：GitHub 搜索与 `gh api` 只读源码（未克隆、未运行任何代码）+ WebSearch / WebFetch。
> 标注约定：**[已查证]** 有链接或已读源码；**[推断]** 由已查证事实推出、或业界惯例但本次没找到一手来源；**[未查到]** 本次搜索没找到可靠来源。
> star 数是 2026-11-13 `gh api` 的实时值。

本项目现状（已读 `packages/client`）：
- `useLayoutMode` 用 ResizeObserver 加 rAF 节流，按容器尺寸三分为 `desk / land / port`，判断依据是盒子尺寸，不看设备类型。这个方向是对的，PokerTH 官方 QML 客户端也是这么做的（见 1.1）。
- 座位用 `ang = π/2 + 2π·pos/n` 等角分布在椭圆上，`rx/ry` 按 layout 取三组常量。
- 已有 `100dvh`、`env(safe-area-inset-*)`、`container-type: size`、`@container`、`touch-action: manipulation`、`overscroll-behavior: none`，manifest 里写的是 `orientation: any`。
- 默认 6 人桌（`server/src/room.ts`：`seats: 6`）。

所以本文主要讲现有方案还缺什么、哪里有坑，不重新讲一遍基础。

---

## 1. 开源扑克客户端 / 牌桌 UI 仓库

### 结论
在 GitHub 上搜 `poker` 时，star 高的仓库几乎都是 AI、求解器或牌力评估库，真正带牌桌 UI、又认真做过横竖屏适配的项目很少。最值得读的两个是 **narmod/pokerth-web-client**（PokerTH 官方 QML 客户端几何算法的 1:1 Web 移植）和 **playpip/pip-web**（Next.js，有 Expo 手机壳）。其余仓库多数只用固定百分比或按断点缩放，主要当反面教材看。

### 依据（仓库表）

| 仓库 | star | 栈 | 横竖屏 / 缩放策略（已读源码） | 借鉴点 |
|---|---|---|---|---|
| [pokerth/pokerth](https://github.com/pokerth/pokerth) | 703 | C++/Qt6 QML | `src/gui/qt6-qml/config/Responsive.qml`：`portrait = h > w`；断点 phonePortrait < 600 宽、tablet 900–1400、desktop ≥ 1400；`landscapeCompact` 在移动端按**高度** < 600 判定，桌面端按宽高比 > 2.1 且高 < 1300 判定，原因写在注释里：最大化的 16:9 窗口带任务栏后约 1.91，不能误判成手机布局 | 按几何尺寸判定布局，再用平台标志（`isMobile`）区分触控和鼠标的变体。**[已查证]** |
| [narmod/pokerth-web-client](https://github.com/narmod/pokerth-web-client) | 22 | 原生 ES 模块 + CSS，PWA | `public/modules/game/layout.mjs`：**横屏**是椭圆环，座位框缩放系数 `boxScale` 用**可行性二分**（14 次迭代，下限 0.55）求出，满足"相邻座位不重叠，且公共牌区放得下"的最大值；自己的权重 `selfWeight` 为 0.3 或 0.5，所以自己底部那格比别人宽；另有 `topCosSquash`、`sideGravity` 等一系列修正。**竖屏**是固定槽位表加二分：左右两列加顶部一排（槽位见下文 2.3）。`seats.mjs`：`autoScaleTable` 给整桌 `transform: scale()`，并缓存测量键（`clientWidth\|scrollWidth\|innerWidth…`），尺寸没变就不写 DOM，注释说明这是为了消除 iPhone 上公共牌闪烁；`_bgDynKeep` 做了 ≤3px 的滞回，防止 1px 抖动。用户可以拖座位，位置按**方向（p/l）× 人数**存成容器宽高的分数 | 1）用二分求最大可行缩放；2）测量缓存，值不变就不写 DOM；3）按方向分别保存布局；4）布局函数写成纯函数，在 Node 里测（`scripts/test-layout.mjs`）。**[已查证]** |
| [playpip/pip-web](https://github.com/playpip/pip-web) | 22 | Next.js 16 + framer-motion + Base UI；`mobile/` 用 Expo 包一层 WebView | `src/lib/tableSeats.ts`：对手只分布在椭圆**上半弧**（自己固定在底部、不在环上）；`FELT_WIDE / FELT_COMPACT / FELT_COMPACT_FULL(_SHORT)` 几套几何参数，按人数和 `TALL_PHONE = (max-aspect-ratio: 1/2)` 选；关键函数 **`alongRail()`：按画出来的椭圆弧长等距放座位，不按等角**，注释说等角在高屏手机上会让座位挤在顶部，在宽屏桌面上会挤在两侧；下注位置用 `betReach` 从座位朝 `focus` 插值。`mobile/app.json` 和 `manifest.ts` 都写了 `orientation: 'portrait'`，即**只做竖屏** | 弧长等距算法可以直接移植到本项目（见 1.3）。**[已查证]** |
| [Monadical-SAS/oddslingers.poker](https://github.com/Monadical-SAS/oddslingers.poker) | 69 | Django + React | `core/js/poker/css.mobile.js`：`is_portrait()` 时桌高取视口高 × 0.8，座位用 `ellipse_positions`（源码 TODO 自己承认"其实是圆不是椭圆"），按钮和筹码偏移用**按人数和方向手写的查表**；桌面和移动各一套组件（`seat.desktop.js` / `seat.mobile.js`） | 反例：手写偏移表维护成本高。好的一面是记忆化（`last_table === table` 时直接返回缓存）。**[已查证]** |
| [Pobermeier/vintage-poker](https://github.com/Pobermeier/vintage-poker) | 103 | React + styled-components + Socket.io | `PositionedUISlot.js`：座位用 `top/left/right/bottom` 百分比绝对定位，再配 **7 档 `max-width` 断点阶梯式 `scale()`** | 反例：断点阶梯缩放在拖动窗口时会跳变。**[已查证]** |
| [Mikhail-MM/React-Poker](https://github.com/Mikhail-MM/React-Poker) | 110 | React（CRA） | `src/Poker.css`：`.p0…p4` 固定座位类；在 `@media (orientation: portrait)` 下对玩家层做 `rotate(90deg)`（这段在源码里已被注释掉） | 反例：靠旋转来兼容竖屏。**[已查证]** |
| [therewillbecode/react-poker](https://github.com/therewillbecode/react-poker) | 136 | React | 发牌、翻牌动画库，最后一次推送在 2019 年 | 只能参考动画，跟布局无关。**[已查证元数据，未读布局]** |
| [wzdwc/TexasPokerGame](https://github.com/wzdwc/TexasPokerGame) | 140 | Vue + TS + midway/socket.io | README 里有手机竖屏 demo GIF；用 `gh api` 取目录树时返回 EOF，没读到源码 | 有中文手机竖屏的参考价值。**[源码未查到]** |
| [CragonGame/CasinosClient](https://github.com/CragonGame/CasinosClient) | 490 | Unity3D C# | 果派德州的完整客户端源码 | Unity 路线可以参考，和本项目的 Web 栈差别大。**[只查了元数据]** |
| [ptwu/distributed-texasholdem](https://github.com/ptwu/distributed-texasholdem) | 85 | socket.io + Express | — | **[只查了元数据]** |
| [apehex/awesome-poker](https://github.com/apehex/awesome-poker) | 430 | 资源列表 | — | 用来继续找仓库的入口 |

没找到的：pokernow 风格的开源网页客户端。搜 `pokernow` 只出来抓取工具、HUD 和日志转换器（例如 [PokernowHUD](https://github.com/EthanLebowitz/PokernowHUD)，19★），没有 pokernow 本身的 UI 源码。Phaser、Godot、PixiJS 做的扑克桌全部是 0–1★ 的练习仓库，不推荐参考。**[已查证：搜了，没有]**

### 对本项目的具体建议

**1.1 座位从"等角"改成"弧长等距"**（移植 pip-web 的 `alongRail`）。

现在的代码是 `ang = π/2 + 2πk/n`。当椭圆在**屏幕像素**上的宽高比偏离 1 时，等角分布在像素空间里并不等距：参数化 $(a\cos\theta, b\sin\theta)$ 的速度是 $\sqrt{a^2\sin^2\theta+b^2\cos^2\theta}$，所以同样的 Δθ 在**长轴两端**对应的弧长更**短**，在短轴两端更长。竖屏 `port` 下 felt 是高的（b > a），座位会挤在顶部和底部，两侧间距偏大；pip-web 的注释描述的就是这种情况："tall phone bunch them across the top"。宽屏桌面正好相反，座位会挤在两侧。
做法：数值积分 $s(\theta)=\int_0^\theta \sqrt{(a\sin t)^2+(b\cos t)^2}\,dt$（a、b 要用**像素**半轴，也就是百分比乘以容器宽高），再按 $s_k = kL/n$ 反查 $\theta_k$。720 步累加加线性插值的复杂度是 O(steps + n·steps)，n ≤ 9 时可以忽略。椭圆周长没有初等闭式，这里离散化误差是 O(1/steps²)（梯形法则），足够用。

```ts
// packages/client/src/seatGeometry.ts —— 纯函数，可在 vitest 中测
export function ellipseSeatAngles(n: number, rxPx: number, ryPx: number, start = Math.PI / 2, steps = 720): number[] {
  const pt = (t: number) => [rxPx * Math.cos(t), ryPx * Math.sin(t)] as const;
  const cum = new Float64Array(steps + 1);
  let [px, py] = pt(start);
  for (let i = 1; i <= steps; i++) {
    const [x, y] = pt(start + (2 * Math.PI * i) / steps);
    cum[i] = cum[i - 1] + Math.hypot(x - px, y - py); px = x; py = y;
  }
  const L = cum[steps];
  return Array.from({ length: n }, (_, k) => {
    const goal = (L * k) / n;
    let i = 1; while (i < steps && cum[i] < goal) i++;
    const f = (goal - cum[i - 1]) / (cum[i] - cum[i - 1] || 1);
    return start + (2 * Math.PI * (i - 1 + f)) / steps;
  });
}
```

`Table.tsx` 里只调用一次，用 `useMemo([n, feltW, feltH])` 缓存，`feltW/feltH` 取自已有的 ResizeObserver。**[推断：算法已查证，代码是我写的，尚未在本项目验证]**

**1.2 自己不放在环上，固定在底部，对手只分布在上方弧段。** pip-web 和 PokerTH（`selfWeight`）都这么做：自己的牌更大、信息更多，需要更宽的底部区域。6 人桌的建议是：底部给自己留一个"宽槽"，权重约 0.5，其余 5 人按弧长分布在剩下的弧上。**[推断，依据是上面两个仓库的源码]**

**1.3 加一个缩放系数 s，并用二分求最大可行值（参考 PokerTH）。** 约束：相邻座位框不重叠，最上排座位的下沿到自己座位框之间要放得下公共牌行和底池。可行性对 s 单调：s 越大框越大，越容易重叠。所以二分 12–14 次就能收敛到 1/2^14 精度，结果写入 CSS 变量 `--seat-scale`。这比现在 `@container (max-height:420px)` 的二值切换平滑，拖动窗口时不会跳档。**[推断]**

**1.4 布局函数写成纯函数并加测试。** 测 n ∈ {2..9} × 若干典型视口（375×667、390×844、844×390、1280×720、1920×1006、2560×1080）：任意两座位矩形不相交，所有座位都在安全区内。PokerTH Web 版就是这么做的（`scripts/test-layout.mjs`）。**[已查证该做法]**

---

## 2. 商业扑克 App 的横竖屏设计惯例

### 结论
公开资料**很少**给出商业 App 的精确座位几何，基本只能查到评测文章的定性描述。能确认的有：
1. GGPoker 和 partypoker 都把竖屏做成了主打的单手模式；
2. 下注靠预设按钮加滑条或手势；
3. 多桌在竖屏下用"迷你卡片或分屏、点一下切换"。

座位的具体位置本次**没查到一手资料**。下面的"竖屏惯例"一节用 PokerTH 官方客户端的竖屏槽位表代替：它开源、可验证，也和商业 App 的常见观感一致，后一点属于推断。

### 依据
- **GGPoker** **[已查证，二手评测]**：竖屏可以单手操作，Fold/Check/Bet 按钮清晰，有预设下注额，"Betting Gears"可以用拇指完成下注；多桌时左上角显示其他桌的迷你手牌，点一下就切过去（[PokerNews 2020](https://www.pokernews.com/news/2020/03/vertical-poker-clients-36721.htm)）。"Smart Betting"会根据算法推荐下注额（[PokerNews 2020](https://www.pokernews.com/news/promotions/2020/05/use-smart-betting-to-improve-your-game-on-ggpoker-37161.htm)）。"最多 4 桌"的说法各来源互相矛盾（[DeucesCracked](https://www.deucescracked.com/poker/best-poker-mobile-only) 与 PokerStrategy 的说法冲突），**需要真机核实**。
- **partypoker** **[已查证]**：竖屏做法是**向上滑动来调下注滑条**，最多 4 桌分屏，在缩小视图里也能直接行动，顶部"+"加桌；上线初期只有 SPINS 是竖屏，MTT 仍是横屏（[PokerNews](https://www.pokernews.com/news/2020/03/vertical-poker-clients-36721.htm)、[pokerfuse](https://pokerfuse.com/news/poker-room-news/211022-exclusive-partypokers-new-mobile-app-switches-portrait-mode/)）。
- **PokerStars** **[已查证，资料较旧]**：2020 年的新 iOS 客户端里牌桌是**横屏**（[worldpokerdeals](https://worldpokerdeals.com/blog/pokerstars-rolls-out-new-ios-mobile-app)）。2019 年加入"以大盲数显示筹码"开关（[vegasslotsonline](https://www.vegasslotsonline.com/news/2019/09/06/new-pokerstars-feature-gives-users-option-to-view-stacks-in-big-blinds/)）。
- **WPT Global** **[只有定性描述]**：有评测称其竖屏布局适合单手玩（[somuchpoker](https://somuchpoker.com/online-poker/mobile-poker-sites)）；2025 年的更新主要是视觉调整（[PokerNews 2025](https://www.pokernews.com/news/2025/06/have-you-tried-the-new-and-improved-wpt-global-software-48813.htm)）。滑条和按钮的具体位置**未查到**。
- **PPPoker / PokerBros / ClubGG** **[只查到商店描述]**：PPPoker 手机端最多 3 桌，支持左右滑动切桌，PC 版可以自定义多个窗口（[CardPlayer](https://cardplayer.com/poker-news/25054-pppoker-releases-new-pc-version-play-up-to-five-customizable-table-windows)）；PokerBros 的 SNG 有 6 人和 9 人桌（[App Store](https://apps.apple.com/ca/app/pokerbros/id1463376042)）；ClubGG 只查到商店页。三者的竖屏座位几何都**未查到**。
- **单手热区** **[二手]**：单手握持时，拇指能舒适够到的大约是屏幕下 2/3，Fold/Call/Raise 和滑条应该放在这里（[egamersworld](https://egamersworld.com/blog/how-portrait-mode-perfected-mobile-poker-ux-OcGeOdGTei)，原文 403，内容来自搜索摘要）。PokerGO 的竖屏桌设计案例覆盖了满桌、6 人、4 人、单挑四种人数的像素级规格，但规格本身没有公开（[Myra Smyth 作品集](https://myrasmyth.myportfolio.com/pokergo-ios-mobile-app)）。

### 竖屏座位惯例（PokerTH 官方槽位，[已查证源码](https://github.com/narmod/pokerth-web-client/blob/main/public/modules/game/layout.mjs)）
坐标是 (x, y) 占桌区宽高的分数；自己在底部中央，单独绘制。

```
TC(.50,.075)
TL(.15,.21)                     TR(.85,.21)
L_upper(.15,.345)               R_upper(.85,.345)
        [ 公共牌 / 底池 ]
L_lower(.15,.65)                R_lower(.85,.65)
L_bottom(.15,.785)              R_bottom(.85,.785)
            [ 自己 BC ]
```
按对手人数取槽位：1→TC；2→TL,TR；3→TL,TC,TR；4→L_upper,TL,TR,R_upper；5→再加 TC；6→L_lower,L_upper,TL,TR,R_upper,R_lower；8→再加 L_bottom/R_bottom。可以看到，**竖屏时对手排成左右两列加顶部一排，不是椭圆**。原因是竖屏的横向空间太窄，椭圆两侧会挤在一起。

### 对本项目的具体建议
- **竖屏（`port`）改用"两列加顶排"的槽位表**，横屏和桌面继续用椭圆加弧长等距。6 人桌（5 个对手）用 `L_upper, TL, TC, TR, R_upper`。**[推断，依据 PokerTH]**
- **动作区**：竖屏时放在底部 dock，按钮高度 ≥ 48px（现在 `port .act` 是 52px，可以保留）。**Fold 放最左、主动作（Call/Raise）放最右**，右手拇指最容易点到主动作，也避免误点 Fold。预设按钮（½ 池、⅔ 池、底池、全下）放在滑条上方。**[推断]**
- **滑条**：除了原生 `<input type=range>`，再给一个"在 Raise 按钮上纵向拖动来调额度"的手势（partypoker 的上滑做法），用 Pointer Events 加 `setPointerCapture`，同时设 `touch-action: none`。按 BB 或 0.5BB 吸附，实现时 `round(x / step) * step`，要用整数筹码算，避免浮点误差。**[推断]**
- **横屏（`land`）**：动作列放右侧，你们已经这么做了。左侧可以放"快捷/预动作"（Check/Fold 预选），右手拇指负责主动作。
- **显示设置**：加"筹码 ↔ BB"切换（PokerStars 2019 年就有）。

---

## 3. 响应式工程做法

### 3.1 视口单位：`dvh / svh / lvh` vs `vh`
**结论**：外层整页容器用 `height: 100dvh`，你们已经这么写了，保留 `100vh` 作为回退。**动画和定位的基准不要用 `dvh`**，因为它会随地址栏伸缩连续变化；需要稳定高度的元素用 `svh`。
**依据** [已查证]：`lv*` 对应浏览器 UI 收起时的大视口，`sv*` 对应 UI 展开时的小视口，`dv*` 在两者之间动态变化；移动端的 `vh` 等于大视口，地址栏露出时内容会溢出；软键盘**不计入**这几个单位（[web.dev](https://web.dev/blog/viewport-units)）。
**建议**：
```css
.app   { height: 100vh; height: 100dvh; }          /* 已有 */
.lobby { min-height: 100svh; }                      /* 大厅改 svh：地址栏收放时不跳 */
```

### 3.2 安全区：`viewport-fit=cover` + `env(safe-area-inset-*)`
**结论**：你们已经设置了 `viewport-fit=cover`，也用了 `env()`。还要补两件事：
1）横屏时左右的刘海和灵动岛区域；
2）**Capacitor 8 安卓上 `env()` 在 WebView < 140 时取值不对**，要改用插件注入的 `--safe-area-inset-*` 变量。
**依据** [已查证]：Capacitor SystemBars 文档说明，WebView < 140 有 Chromium bug，`env(safe-area-inset-*)` 取不到正确值；`insetsHandling: "css"` 时会注入 `--safe-area-inset-*`；Capacitor 9 会把默认值改为 `native`（[Capacitor SystemBars](https://capacitorjs.com/docs/apis/system-bars)）。Android 15 在 targetSdk 35 下强制 edge-to-edge（[capawesome 指南](https://capawesome.io/blog/capacitor-edge-to-edge-and-safe-areas-guide/)，二手）。
**建议**：
```css
:root {
  --sat: var(--safe-area-inset-top,    env(safe-area-inset-top, 0px));
  --sar: var(--safe-area-inset-right,  env(safe-area-inset-right, 0px));
  --sab: var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px));
  --sal: var(--safe-area-inset-left,   env(safe-area-inset-left, 0px));
}
/* 全局把 env(safe-area-inset-*) 替换为 var(--sa*)；横屏左侧也要避让 */
[data-layout="land"] .felt-wrap { padding-left: max(12px, var(--sal)); }
```

### 3.3 `visualViewport`：软键盘与 iOS 地址栏
**结论**：牌桌上唯一会弹出键盘的地方是聊天框和下注金额输入框。
- **安卓 Chrome 108+** 默认是 `resizes-visual`：只缩视觉视口，布局视口不变，`position: fixed` 的元素可能被键盘盖住。
- **iOS** 不支持 `interactive-widget`。

两边要分开处理。
**依据** [已查证]：`interactive-widget` 有三个取值 `resizes-visual`（默认）、`resizes-content`、`overlays-content`，iOS 上的 Chrome 也不支持，因为它用的是 WebKit（[Chrome 博客](https://developer.chrome.com/blog/viewport-resize-behavior)）。`visualViewport` 提供 `offsetTop/height/scale` 属性和 `resize/scroll/scrollend` 事件（[MDN](https://developer.mozilla.org/en-US/docs/Web/API/VisualViewport)）。
**建议**：
```html
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content" />
```
```ts
// 键盘弹出时把聊天输入条抬到可见区底部；只在输入框聚焦时启用，避免平时抖动
const vv = window.visualViewport;
function onVV() {
  if (!vv) return;
  const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop); // 估计被遮挡的高度
  document.documentElement.style.setProperty("--kb", `${Math.round(kb)}px`);
}
vv?.addEventListener("resize", onVV); vv?.addEventListener("scroll", onVV);
// CSS: .chat-input { transform: translateY(calc(-1 * var(--kb, 0px))); }
```
注意：你们的 `useLayoutMode` 看的是 `.app` 的盒子。如果用了 `resizes-content`，安卓键盘弹出会让 `.app` 变矮，可能把 `port` 误判成 `land`。**建议键盘打开期间（聚焦输入框时）冻结 layout 判定。** **[推断]**

### 3.4 ResizeObserver + 容器查询
**结论**：你们已有 `container-type: size` 和 `@container`。还要补两点：
1）**判定加滞回**，避免拖动窗口跨过阈值时来回跳；
2）**连续量用 CSS 变量和 `cq*` 单位表达**，离散档位只留给"整体结构要变"的场合（desk/land/port）。
**依据** [已查证]：Chrome 105、Safari 16 起支持 size 容器查询和 cq 单位（[Chrome 博客](https://developer.chrome.com/blog/cq-polyfill)）；Firefox 110+ 的说法来自二手来源。PokerTH Web 版的 `_bgDynKeep` 有 ≤3px 的滞回，`autoScaleTable` 有测量缓存，尺寸没变就不写 DOM（已读源码）。
**建议**（替换 `decide`）：
```ts
const H = 24; // px 滞回带
const decide = (w: number, h: number, prev: LayoutMode): LayoutMode => {
  const desk = prev === "desk" ? w >= 1000 - H && h >= 560 - H : w >= 1000 + H && h >= 560 + H;
  if (desk) return "desk";
  const landNow = h < 560 && w > h * 1.15;
  const landKeep = h < 560 + H && w > h * 1.05;       // 已在 land 时放宽
  return (prev === "land" ? landKeep : landNow) ? "land" : "port";
};
```
另外：ResizeObserver 回调里如果改了被观察元素自身的尺寸，会触发 "ResizeObserver loop completed with undelivered notifications"。你们用 rAF 延后 `setState` 可以规避这个问题，**保留这个写法**。**[这一条属于经验，本次没找到一手链接]**

### 3.5 方向检测与锁定：`matchMedia` / `screen.orientation.lock()` / manifest / Capacitor
**结论**：
- **网页端不要依赖锁方向。** 用 `matchMedia('(orientation: portrait)')` 或者直接比较盒子宽高（你们现在的做法）就够了。
- **iOS Safari 不支持 `screen.orientation.lock()`**，iOS 也忽略 manifest 里的 `orientation`。
- 安卓 Chrome 只有在全屏时才能锁。
- App 端用 `@capacitor/screen-orientation`，但要注意 iPad 和安卓大屏的限制。

**依据** [已查证]：
- MDN：通常只在移动设备且全屏时才允许锁定；可能抛出 `NotSupportedError/SecurityError/AbortError/InvalidStateError`（[MDN lock](https://developer.mozilla.org/en-US/docs/Web/API/ScreenOrientation/lock)）。
- caniuse：iOS Safari 和桌面 Safari 全部版本都不支持 `lock`，Chrome Android 支持（[caniuse](https://caniuse.com/mdn-api_screenorientation_lock)）。browser-compat-data 的 issue 转引了 Apple 16.4 发布说明，说 `"lock" in screen.orientation` 返回 false（[BCD #19355](https://github.com/mdn/browser-compat-data/issues/19355)）。firt.dev 写的是"16.4 起部分支持"，两者冲突，**以运行时特性检测为准**。
- iOS PWA：manifest 的 `orientation` 不支持，`fullscreen` 显示模式会回退成 `standalone`，Fullscreen API 只在 iPad 上可用（[firt.dev](https://firt.dev/notes/pwa-ios/)）。
- Capacitor：`lock({orientation})`、`unlock()`、`addListener('screenOrientationChange')`；**iPad 默认允许多任务分屏并忽略锁定**，要在 Info.plist 里设 `UIRequiresFullScreen=true`；**Android targetSdk 36 起，`lock()` 在 Android 16+ 的大屏设备上无效**（[Capacitor Screen Orientation](https://capacitorjs.com/docs/apis/screen-orientation)）。
- Capacitor 原生模板 **[已读源码]**：`android-template/.../AndroidManifest.xml` 的 MainActivity 默认 `configChanges="orientation|keyboardHidden|keyboard|screenSize|locale|smallestScreenSize|screenLayout|uiMode|navigation|density"`，旋转时**不会**重建 Activity，WebView 状态得以保留；iOS 模板的 `UISupportedInterfaceOrientations` 在 iPhone 上默认是 Portrait、LandscapeLeft、LandscapeRight，iPad 上四个方向全开（[ionic-team/capacitor](https://github.com/ionic-team/capacitor/tree/main/android-template)）。

**建议**：
- manifest 保持 `"orientation": "any"`；在安卓上它可能会无视用户的系统旋转锁（来自论坛二手说法），如果用户反馈问题，改成**删掉这个字段**。
- 用户要求的"App 横屏/竖屏两种模式"：做成**设置项"跟随系统 / 锁竖屏 / 锁横屏"**，只在 Capacitor 环境下调用 `ScreenOrientation.lock`。网页端隐藏这个选项，或者降级为"全屏后尝试锁定、失败就提示"：
```ts
import { Capacitor } from "@capacitor/core";
export async function applyOrientationPref(p: "auto" | "portrait" | "landscape") {
  if (Capacitor.isNativePlatform()) {
    const { ScreenOrientation } = await import("@capacitor/screen-orientation");
    return p === "auto" ? ScreenOrientation.unlock() : ScreenOrientation.lock({ orientation: p });
  }
  const so = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
  if (p === "auto" || typeof so?.lock !== "function") return;            // iOS Safari 走这里
  try { await document.documentElement.requestFullscreen(); await so.lock(p); } catch { /* 静默降级 */ }
}
```
- iOS 原生工程里保留三个方向（Capacitor 默认就是），由插件在运行时收窄。iPad 是否设 `UIRequiresFullScreen` 是产品决策：设了就失去分屏，**建议不设**，iPad 跟随系统方向。

### 3.6 窗口拖动缩放时避免布局抖动
**结论**：拖动窗口时，**结构判定是离散的，走 rAF、滞回加 setState；几何量是连续的，走 CSS 变量加 transform，不触发 React 重渲染。**
**依据** [已查证]：PokerTH Web 版用整桌 `transform: scale()` 自适应，值没变就不写 DOM，以此消除 iOS 重绘闪烁；vintage-poker 的断点阶梯式 scale 是反例（都已读源码）。
**建议**：
1. 座位坐标用 `left/top` 百分比（已有），座位框大小用 `transform: scale(var(--seat-scale))`。`--seat-scale` 在 ResizeObserver 的 rAF 回调里**直接写到 DOM style 上**，不经过 React state，并且做到"值不变不写"。
2. 牌、筹码、动画的元素加 `will-change: transform` 时要克制，只给正在动画的元素加，否则会占用大量图层内存。**[推断]**
3. `content-visibility: auto` 只适合**折叠的侧栏和长日志**（`.log`），**不要用在牌桌上**，因为牌桌始终在屏幕内，加了没有收益。**[推断]**
4. Tauri：`tauri.conf.json` 的窗口配置加 `"minWidth": 360, "minHeight": 560`（字段名已查证：[Tauri config](https://v2.tauri.app/reference/config/)），防止窗口被拖到布局无法成立的尺寸。Tauri 没有宽高比约束字段（本次查阅的文档中没有）。

### 3.7 触控热区、`touch-action`、`pointer: coarse`
**结论**：现在 `@media (pointer: coarse) { .btn { min-height: 40px } .btn-sm { min-height: 34px } }` **低于**平台建议值，要提高。
**依据**：WCAG 2.2 SC 2.5.8（AA）要求最小 24×24 CSS px，或者满足间距例外；2.5.5（AAA）要求 44×44 **[已查证]**（[Deque](https://dequeuniversity.com/resources/wcag-2.2)、[Smashing](https://smashingmagazine.com/2024/07/getting-bottom-minimum-wcag-conformant-interactive-element-size/)）。Apple HIG 是 44pt，Material 是 48dp，这两个数字来自二手汇总 **[未直接打开官方页]**。
**建议**：
```css
@media (pointer: coarse) {
  .btn, .act { min-height: 48px; }
  .btn-sm   { min-height: 40px; position: relative; }
  .btn-sm::after { content: ""; position: absolute; inset: -4px; } /* 视觉 40、热区 48 */
}
.felt, .stage { touch-action: none; }      /* 牌桌区禁止平移/缩放手势，交给自定义手势 */
.side, .log   { touch-action: pan-y; overscroll-behavior: contain; }
```
PokerTH Web 版也用 `(pointer: coarse)` 作为"触控变体"的判据，用 `(hover: hover) and (pointer: fine)` 判断桌面（已读源码）。

### 3.8 iOS 双击缩放与橡皮筋回弹
**结论**：
- iOS 10 起 **`user-scalable=no` 会被忽略**，留着也没用，还违反可访问性要求。
- `touch-action: manipulation` 只能去掉点击延迟，**不能保证**禁止双击缩放。
- `overscroll-behavior: none` 从 iOS 16 起可以阻止回弹。

**依据** [已查证]：WebKit 在 iOS 10 交互变更中宣布忽略 user-scalable 等设置（[WebKit](https://webkit.org/?p=7367)）；`touch-action: manipulation` 用于快速点击（[WebKit](https://webkit.org/?p=5610)）；`overscroll-behavior` 从 Safari 16 起支持（[WebKit bug 176454](https://webkit.org/b/176454) 及搜索结论）。
**建议**：从 viewport meta 中删掉 `user-scalable=no`。牌桌区用 `touch-action: none` 加 `overscroll-behavior: none`（后者 `html, body` 上已有），这样桌面区域本身就不会触发双击缩放；文本区域保留缩放能力。**不要**用全局 `touchend` 拦截脚本（双击计时 hack），它会误伤快速连点。

### 3.9 横屏隐藏状态栏和地址栏
**结论**：
- **网页**：iOS Safari 无法用代码隐藏地址栏，Fullscreen API 只在 iPad 上可用；**PWA standalone** 加上 `black-translucent` 状态栏可以获得最大可用面积。安卓 Chrome 可以在用户点击后调 `requestFullscreen()`。
- **App**：用 Capacitor SystemBars 的 `hide()`。

**依据** [已查证]：firt.dev 指出 `black-translucent` 仍是 iOS 上获得全屏效果的唯一途径，`apple-mobile-web-app-status-bar-style` 从 iOS 15 起被标为过时，但这个值依然有效（[firt.dev](https://firt.dev/notes/pwa-ios/)）；SystemBars 提供 `hide({ bar })`（[Capacitor](https://capacitorjs.com/docs/apis/system-bars)）。
**建议**：
```html
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
<meta name="mobile-web-app-capable" content="yes" />
```
App 端在 `land` 布局时 `SystemBars.hide()`，切回 `port` 时 `show()`；同时监听 `screenOrientationChange`。**[推断]**

### 3.10 其他坑（本项目已有代码中发现）
- `index.html` 从 Google Fonts 加载了 8 个字体族。Capacitor 或 Tauri **离线打包**时会取不到，国内网络也不稳定。**建议**用 `@fontsource/*` 把字体打包到本地，只保留实际用到的字重。**[推断]**
- `[data-layout="land"] .side { width: min(440px, 70vw) }` 里的 `vw` 是相对窗口的，在 Tauri 小窗里没问题；但如果以后牌桌嵌在别的容器里，应改用 `cqw`。

---

## 4. 设计系统与扑克 UI 可读性

### 结论
- **无样式原语用 Radix Primitives，组件骨架用 shadcn/ui 的复制粘贴模式**：两者都按需引入，不会锁死你们现有的多皮肤 CSS 变量体系。
- **数字字体用等宽数字**：Geist Mono 或 JetBrains Mono（后者已在用）。
- **Polymarket 前端没有开源**，只开源了 SDK；**Figgie 没找到公开的设计分析**。
- 扑克可读性的三个硬要求：四色牌可选、筹码数字等宽且格式统一、行动计时器不能只靠颜色表达。

### 依据
| 资源 | star | 说明 |
|---|---|---|
| [radix-ui/primitives](https://github.com/radix-ui/primitives) | 19,499 | 无样式、可访问的 Dialog/Popover/Slider/Toggle 组件。**Slider 原生支持键盘、指针和步进**，适合做下注条 **[已查证元数据；Slider 能力属于经验]** |
| [radix-ui/themes](https://github.com/radix-ui/themes) | 8,849 | 带样式的主题层；和你们自建的皮肤体系有重叠，**不推荐**整体引入 |
| [shadcn-ui/ui](https://github.com/shadcn-ui/ui) | 128,116 | 把代码复制进仓库，可改性强；依赖 Tailwind（本项目没用 Tailwind，只抄结构即可） |
| [vercel/geist-font](https://github.com/vercel/geist-font) | 3,758 | Geist Sans / Mono |
| [adobe/react-spectrum](https://github.com/adobe/react-spectrum) | 16,034 | React Aria 的 `usePress` 统一了鼠标、触控和键盘的按压语义，可以用来解决移动端 hover 残留、误触等问题 **[经验]** |
| [tradingview/lightweight-charts](https://github.com/tradingview/lightweight-charts) | 17,850 | 如果要做筹码曲线或战绩图，用它比通用图表库轻 |
| Polymarket | — | 组织下只找到 SDK、合约和 agents（例如 [clob-client](https://github.com/Polymarket/clob-client) 515★、[agents](https://github.com/Polymarket/agents) 3,817★），**没有前端 UI 仓库** **[已查证：搜了组织仓库]** |
| Jane Street Figgie | — | 官方只说明了游戏的来历（2013 年发明，2020 年远程实习时做了线上版），提供网页版 figgie.com 和 App（[Jane Street](https://www.janestreet.com/culture/street-view/level-up-your-trading-skills-with-the-new-figgie-app)）；**UI 设计分析和技术栈未查到**（OCaml 论坛只有人提问，没有答案） |

可读性：
- **四色牌** **[已查证]**：黑桃黑、红心红、梅花绿、方块蓝，由 Mike Caro 在 1992 年推广；几乎所有线上房间都提供这个选项。但标准四色**对红绿色盲不友好**，红心和梅花看起来会相同（[Wikipedia](https://en.wikipedia.org/wiki/Four-color_deck)、[pokerchipforum](https://pokerchipforum.com/threads/four-colored-decks.104967)）。
- **筹码以 BB 显示**：PokerStars 2019 年起支持 **[已查证]**。

### 对本项目的具体建议
1. **牌面配色方案三选一**，写进 `skins.ts` 作为与皮肤正交的设置项：
   - 经典双色；
   - 标准四色：♠ `#111`，♥ `#d32f2f`，♣ `#2e7d32`，♦ `#1565c0`；
   - **色盲安全四色**：♠ 黑，♥ 红 `#d55e00`，♣ 蓝 `#0072b2`，♦ 黄橙 `#e69f00`。取自 Okabe–Ito 调色板，**这个颜色组合是推断，需要用 Coblis 等色盲模拟器验证**。
   - 无论选哪种，**花色符号都必须保留**，颜色只作为冗余编码。
2. **数字格式**：全局 `font-variant-numeric: tabular-nums;`，用 `Intl.NumberFormat('zh-CN')` 加千分位；空间不够时用紧凑格式 `Intl.NumberFormat('zh-CN', { notation: 'compact' })`，例如 1.2万（注意中文 locale 下会输出"万"）。提供"筹码 / BB"切换，BB 值保留一位小数（`12.5 BB`）。
3. **行动计时器**：在座位框外圈画一个环形进度（SVG `stroke-dashoffset` 或 `conic-gradient`），**同时**显示剩余秒数文字。最后 5 秒在环变红之外再加脉冲动画和振动（Capacitor Haptics，只在 App 端用），不要只靠颜色。环的进度要基于**服务器时间戳**插值（你们已有 `serverNow`），不能本地自减，否则断线重连后会错位。
4. **当前行动者**：除了高亮描边，再加一个"轮到你"的底部条，并在 `prefers-reduced-motion: reduce` 时关闭脉冲动画。
5. **对比度**：筹码和名字的文字对背景至少达到 WCAG AA 4.5:1。6 套皮肤里的 `--seat-ink / --seat-bg` 建议写一个 vitest 脚本，自动计算对比度。**[推断]**

---

## 5. 本项目落地清单（按优先级）

| 优先级 | 事项 | 文件 / 参数 | 验证方式 |
|---|---|---|---|
| P0 | 删掉 viewport 中的 `user-scalable=no`，加上 `interactive-widget=resizes-content` | `packages/client/index.html` | iOS 和安卓真机：牌桌区双击不缩放，聊天框不被键盘遮挡 |
| P0 | `useLayoutMode` 判定加 24px 滞回；输入框聚焦时冻结判定 | `src/Table.tsx` `decide()` | 在 1000px 和 560px 阈值附近慢慢拖动窗口，确认不闪烁 |
| P0 | 触控热区：coarse 指针下 `.btn/.act ≥ 48px`，`.btn-sm` 用 `::after` 扩到 48px | `src/styles.css:737` | DevTools 触控模拟下量热区尺寸 |
| P0 | 牌桌区 `touch-action: none`；`.side/.log` 设 `pan-y` 和 `overscroll-behavior: contain` | `src/styles.css` | iOS 上滑动牌桌没有回弹和缩放 |
| P1 | 座位改为弧长等距（`ellipseSeatAngles`），用于 desk/land；自己固定在底部宽槽 | 新增 `src/seatGeometry.ts` + vitest | 测试：n=2..9 × 6 种视口，任意两座位矩形不相交 |
| P1 | 竖屏 `port` 改用 PokerTH 式"两列加顶排"槽位表 | 同上 | 375×667 和 390×844 截图，座位不挤、公共牌不被挡 |
| P1 | `--seat-scale` 用二分求最大可行值，通过 DOM style 直接写入，值不变就不写 | 同上 + `Table.tsx` | 拖动窗口时 Performance 面板里没有 React commit，只有 style recalc |
| P1 | 安全区变量统一为 `var(--safe-area-inset-*, env(...))`，横屏左侧也避让 | `src/styles.css` | 刘海机型横屏左右两个方向都检查 |
| P2 | Capacitor 接入：`@capacitor/screen-orientation` 加"跟随系统 / 锁竖 / 锁横"设置；SystemBars 在 `land` 时隐藏 | 新增 `src/platform.ts` | iPhone、安卓手机、iPad（预期：锁定被忽略）分别测试 |
| P2 | 字体本地化（`@fontsource`），去掉 Google Fonts 外链 | `index.html` / `main.tsx` | 断网启动 App，字体正常 |
| P2 | 牌面三种配色（含色盲安全方案）加"筹码 / BB"切换，全局 `tabular-nums` | `skins.ts`、`styles.css` | 色盲模拟器截图对比 |
| P2 | 行动计时环加秒数文字，基于 `serverNow` 插值；适配 `prefers-reduced-motion` | `Table.tsx` | 断线重连后计时环与服务器一致 |
| P3 | Tauri 窗口 `minWidth: 360, minHeight: 560` | 以后的 `src-tauri/tauri.conf.json` | 拖到最小尺寸时布局仍成立 |
| P3 | PWA 加 `black-translucent` 状态栏 meta；manifest 的 `orientation` 观察用户反馈后再决定是否删除 | `index.html`、`manifest.webmanifest` | iOS 上添加到主屏幕后检查状态栏区域 |

### 本次未能查证、需要真机或进一步确认的事项
- GGPoker、WPT Global、ClubGG、PPPoker、PokerBros 的**竖屏座位精确几何和按钮布局**：公开资料只有定性描述，需要真机截图对照。
- GGPoker 竖屏最多几桌：各来源说法冲突。
- iOS 最新版本（iOS 26/27）是否已实现 `screen.orientation.lock()`：caniuse 显示不支持，firt.dev 写的是部分支持，**以运行时特性检测为准**。
- Capacitor SystemBars 的 `insetsHandling` 默认值：以实际安装的 `@capacitor/core` 版本文档为准，文档说明 9.x 会改成 `native`。
