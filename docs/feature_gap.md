# 功能完整性 + 缺陷预防 对标调研

> 调研日期：2026-11-13。对象：`packages/core/src`（game / pots / evaluator / history / view）、`packages/server/src`（room / server）、`packages/client/src`（只看了用到的协议消息），以及 `packages/core/test`、`test/` 下的测试。
> 本文没有改动任何源码或测试。复现脚本放在会话临时目录里，项目里没有新增文件。
>
> **标注约定**
> - **【已查证】**：有可点开的外部链接；或者是本地实跑复现过的（会写明"实跑"）。
> - **【推断】**：根据代码阅读或通用规则推理得出，没有外部一手来源，也没有实跑。
> - **【查不到】**：搜了，但找不到可靠来源。
>
> 来源质量提示：PokerNow 的资料来自官方博客和官方 newsletter。GGPoker、ClubGG、WPT Global、Lipoker 能找到的多是评测站或聚合站，可靠性较低，正文里会逐条标出。PokerStars 没有找到官方帮助页面。

---

## 0. 本项目已实现的功能（读源码得出的基线）

| 模块 | 已实现 |
|---|---|
| 规则引擎 `game.ts` | 无限注德州 2–N 人；单挑时按钮位下小盲、翻前先行动（L176–178）；发牌从按钮左侧开始，每人一张轮两圈；每条街先烧一张牌；最小加注追踪（`minRaise`）；不足额全下加注不重开行动（`raiseSeq` / `actedAtRaise`，L134、L218）；退回未被跟注的下注（L239–256）；所有人全下后自动发完公共牌（L275–284）；`turnSeq` 防止过期操作；超时自动动作：能过牌就过牌，否则弃牌（L234）；有人可以免费过牌时不允许弃牌（L202） |
| 底池 `pots.ts` | 主池和多个边池；弃牌者的筹码作为死钱计入；奇数筹码按位置分：从按钮左侧开始，第一个赢家拿（TDA 19） |
| 牌力 `evaluator.ts` | 5–7 张牌单遍计数；A-2-3-4-5（wheel）顺子；与朴素 C(7,5) 枚举实现对拍了 2 万手 |
| 牌谱 `history.ts` | 每手记录（开始筹码、投入、赢得、净值、动作序列、退款）；最多保留 300 手；隐私规则：自己的底牌永远可见，别人的底牌只有亮牌后才可见 |
| 服务器 `room.ts` / `server.ts` | 权威服务器；全量快照加单调版本号 v；token 断线续座；reqId 幂等；掉线后 8s 自动行动；状态原子落盘、重启后恢复；房主可以添加或移除机器人、开始游戏；换座（筹码跟着走）；补码到起始筹码；账本（买入、补码次数、当前筹码、净值、手数、赢的手数）；观战（座位满了，seat = -1） |
| 协议里有、客户端没接 | `sitOut`（坐出）：协议和服务端都支持（room.ts L237），但 `packages/client/src` 里没有任何地方发送它（grep 结果为 0） |

---

## 表 1：功能对标矩阵

列说明：「PokerNow」「其他产品」两列写对方有没有这个功能以及来源；「本项目状态」写 已实现 / 部分实现 / 缺失 / 有 bug。

| # | 功能 | PokerNow | 其他产品 | 本项目状态 | 优先级 |
|---|---|---|---|---|---|
| 1 | **房主暂停 / 恢复 / 本手结束后停止** | 有。可暂停和重启游戏【已查证 [PN-club]】；"Stop game (next hand)"在本手结束后停止，重开时随机定庄、免除缺的盲注【已查证 [PN-2021]】 | 线下规则里 TD 可以停止牌局（TDA 10D，属于锦标赛场景） | **缺失**。`running` 只能由 `start` 置为 true，协议里没有暂停或停止的消息（protocol.ts L12–23；room.ts L230） | P0 |
| 2 | **改盲注 / 改游戏设置** | 有。房主在 Options > Game 里改设置，其他玩家只能看【已查证 [PN-2021]】；俱乐部还支持多个盲注级别和预设【已查证 [PN-club]】 | ClubGG 建桌时设置买入和盲注【已查证，评测站 [ClubGG-PL]】 | **缺失**。房间配置在 room.ts L83 写死为 5/10、1000 筹码、6 座；没有修改入口 | P0 |
| 3 | **踢人 / 设为离开（away）** | 有。可以把玩家设为 away，或移出牌桌【已查证 [PN-club]】 | — | **部分实现**。只能移除机器人（room.ts L218），不能对真人做任何操作 | P0 |
| 4 | **批准入座请求** | 有。房主可以拒绝入座请求【已查证 [PN-2021]】；俱乐部成员也要经过批准【已查证 [PN-club]】 | ClubGG：加入俱乐部需要管理员审批【已查证，二手 [ClubGG-OI]】 | **缺失**。`join` 自动给新人分空座（room.ts L116–117）；房间号是 6 位数字（server.ts L171），没有密码，可以被猜到 | P0 |
| 5 | **筹码调整 / 自定义买入额 / 最小最大买入** | 有。最小和最大买入、加买（add-on）、按玩家控制余额【已查证 [PN-club]】 | — | **部分实现**。只能"补到起始筹码"（room.ts L160–170）；输光后下一手开始前自动补码（L380–385）；不能自选买入额，没有房主审批 | P1 |
| 6 | **Rathole 保护**（防止离桌后带更少筹码回来） | 有。叫 "Rathole Time"【已查证 [PN-club]】 | — | **不适用 / 缺失**。真人本来就没有离桌功能 | P2 |
| 7 | **离桌 / 兑现（stand up / cash out）** | 有（PokerNow 账本里有买入、兑出、净值三栏，见 #18 下方说明）【推断：账本 CSV 的列名没找到官方说明】 | 通用 | **缺失**。协议里没有给真人离桌的消息；账本的 `leftWith` 只在移除机器人时写入（room.ts L224） | **P0** |
| 8 | **坐出（sit out）/ 留座** | 有 away 状态；可以设置"是否给 away 玩家发牌"【已查证 [PN-2021]】 | PokerStars 类客户端有"下一手坐出""下一个大盲坐出"，坐出超过一定时间会被收回座位【查不到官方页面；只有三方指南 [SitOut-guide]】 | **部分实现**。服务端支持 `sittingOut`，客户端没有接（见 §0）；**掉线或连续超时的玩家不会自动坐出**：`canPlayNextHand` 不看 `connected`（game.ts L105），所以掉线的人每手照样被发牌、交盲注，每次轮到他都要等 8s 才自动弃牌 | **P0** |
| 9 | **等待大盲（wait for BB）/ 补盲（post dead blind）/ 缺盲追缴** | 【查不到 PokerNow 的官方说明】。PokerNow 的停止功能提到"重开时免除缺的盲注"【已查证 [PN-2021]】，说明它记录了缺盲 | Robert's Rules：新玩家可以等大盲，也可以补一个大盲后立即入局；不能在大盲和按钮之间入局；回来的玩家要补上缺的盲注或者等大盲【已查证 [RRP-blinds]】 | **缺失**。新玩家下一手直接被发牌，不管坐在什么位置（game.ts L161、L166） | P1 |
| 10 | **预选动作**（check/fold、check、call any） | 【查不到 PokerNow 官方说明】 | 在线客户端普遍有【查不到可靠来源，只有三方教程 [Online-UI]】 | **缺失**。客户端只在轮到自己时显示操作按钮（Table.tsx） | P1 |
| 11 | **Run It Twice** | 有。只用于现金局，限 NLHE 和 PLO Hi；所有被询问的玩家都同意才发两次；翻牌后全下则共用翻牌、转牌和河牌各发两次，每次赢一半底池【已查证 [PN-RIT]】 | GGPoker 可以 Run It 3 次【已查证 [GG-PN]】；ClubGG 有 RIT【已查证，评测站 [ClubGG-PL]】；PokerStars 规则文件目录里有 "Run it Twice" 一节【只看到目录，正文没打开 [PS-rules]】 | **缺失**（README 也列在"还没做"里） | P2 |
| 12 | **亮牌 / 盖牌（show/muck）；赢家可以选择不亮** | 【查不到 PokerNow 官方说明】 | TDA 16B：非全下的摊牌中，其他人都盖牌时最后一个人不用亮牌；TDA 15：有人全下后所有牌必须亮出【已查证 [TDA15]】 | **部分实现，且与规则不一致**。摊牌时所有没弃牌的人强制亮牌，包括输家（game.ts L329，`revealed: [...strength.keys()]`）；靠别人弃牌赢下的人不能选择亮牌 | P1 |
| 13 | **时间银行（time bank）** | 有。可以设置决策时间、摊牌时间、时间银行【已查证 [PN-club]】 | GGPoker 改成了 Time Bank Card，可以花 1BB 买 30s【已查证 [GG-TB]】；ClubGG 可以开关时间银行，每 10–30 手补充【已查证，评测站 [ClubGG-PL]】 | **缺失**。只有固定的 20s 和掉线后的 8s（room.ts L29–34） | P1 |
| 14 | **观战** | 有 spectator mode（与 RIT 同期发布）【已查证，只有标题 [PN-BMC]】 | 通用 | **部分实现**。座位满了的人自动成为观战者（seat = -1，看不到任何底牌）；但没有观战名单，没有"不入座只观战"的选项（`join` 有空座就强制入座） | P2 |
| 15 | **聊天 / 表情** | 【查不到官方说明】 | Lipoker：自带聊天和视频【已查证，聚合站 [Lipoker-AT]】 | **缺失** | P1 |
| 16 | **牌谱导出（PokerStars 文本格式等）** | PokerNow 能导出 CSV 日志；社区有工具把它转成 PokerStars 格式【已查证 [PN-conv]】 | GGPoker 有 PokerCraft【已查证 [GG-PN]】；Replay Poker 可以重放历史手【已查证 [Replay-help]】；PokerStars 格式没有公开规范【已查证：PHH 论文这样说 [PHH]】 | **部分实现**。服务端有结构化的 HandRecord（history.ts），客户端有牌谱面板；但没有文本导出和下载，也没有重放器 | P1 |
| 17 | **账本（buy-in / buy-out / net）** | 有，实时账本和排行榜【已查证 [PN-club]】；可以分别下载账本和日志 CSV【已查证，二手 [PN-ledger2]】 | Lipoker 结束时出 Venmo 结算榜【已查证，聚合站 [Lipoker-AT]】 | **部分实现**。有买入、补码、当前筹码、净值；**没有兑出（buy-out）**，因为不能离桌；没有 CSV 导出 | P1 |
| 18 | **断线处理** | 掉线的人按"是否给 away 玩家发牌"设置处理【已查证 [PN-2021]】 | 有些网络在时间银行用尽后把人设为坐出【三方，不是 PokerStars [SitOut-guide]】 | **部分实现**。续座、快照、幂等都做得扎实（chaos 和 restart 测试覆盖）；但掉线的人会一直被发牌（见 #8） | P0 |
| 19 | **多桌** | 有俱乐部和多桌锦标赛【已查证 [PN-club]、[PN-MTT]】 | 通用 | **缺失**。一个房间只有一张桌子 | P2 |
| 20 | **锦标赛盲注结构 / 涨盲** | 有多盲注级别和 MTT【已查证 [PN-club]】 | 通用 | **缺失** | P2 |
| 21 | **straddle / 前注（ante）/ bomb pot / 7-2 奖励 / 双公共牌** | PokerNow 有 bomb pot、7-2 bounty、double board（后两个只给 PLUS 会员）【已查证 [PN-72]、[PN-DB]】 | — | **缺失**。配置里连 ante 字段都没有 | P2 |
| 22 | **兔子牌（rabbit hunt）/ 全下保险** | — | GGPoker 有兔子牌和保险【已查证 [GG-PN]】；WPT Global 有兔子牌、保险、Time Extension【已查证，可靠性低 [WPT-PF]】 | **缺失**。TDA 28 在线下禁止兔子牌【已查证 [TDA15]（同一份 PDF）】 | P2 |
| 23 | **房主转移** | 【查不到】 | — | **缺失**。`hostId` 固定为第一个加入的人（room.ts L115）；房主一直不回来，就没人能开始游戏或加机器人 | P1 |
| 24 | **全下后亮牌、逐街放慢发牌** | 【查不到】 | TDA 15：全下且行动结束后，所有牌立即亮出【已查证 [TDA15]】 | **部分实现**。引擎在同一次调用里发完所有街（game.ts L276–283），底牌只在最后 `showdown` 时公开（view.ts L44）；客户端拿到的是一批事件，能不能先亮牌再逐街展示取决于前端动画【推断】 | P1 |

---

## 表 2：规则边界情况清单

"本项目当前行为"一列标为"实跑"的，都在会话临时目录里用 `node` 直接运行项目源码复现过（Node 24 原生 TS）。

| # | 情况 | 正确行为与依据 | 本项目当前行为 | 有测试吗 | 建议的测试用例 |
|---|---|---|---|---|---|
| E1 | **单次不足额全下加注**：已经行动过的人面对它，能不能再加注 | 不能。TDA 2015 Rule 44："all-in wager of less than a full raise does not reopen betting for a player who has already acted and is not facing at least a full raise"【已查证 [TDA15]】 | 正确（game.ts L134、L218） | ✅ engine.test.ts L107–134 | 已有 |
| E2 | **多次不足额全下累计达到一次完整加注**：例如 A 下注 100，B 全下 150（+50），C 全下 210（+60），D 跟注；回到 A 时，A 要面对 +110，≥ 完整加注 100 | **A 应该可以再加注**。TDA 44 的判断标准是"轮回到他时面对的是否至少是一次完整加注"，看的是累计额【已查证 [TDA15]】；Card Player 也提到累计多次短全下的情形【已查证，二手 [CP-cumul]】；TDA 论坛 2012 年讨论过把累计规则写明【已查证 [TDA-forum-6500]】 | **🐞 bug（实跑）**：A 的 `legalActions` 返回 `canRaise: false, callAmount: 110`。原因：引擎只在单次增量 ≥ `minRaise` 时才 `raiseSeq++`（game.ts L218），没有累计"该玩家上次行动以后的总增量" | ❌ | `cumulative short all-ins reopen action`：按上面的筹码（B=150、C=210）构造，断言 `legalActions(A).canRaise === true`，并且 `minRaiseTo === 210 + 100` |
| E3 | **本身就是完整加注的全下，后面跟一次短全下**（pokerkit #45 的场景）：UTG 全下 16（完整加注），BTN 跟注，SB 全下 19（+3），BB 跟注 → BTN 不能再加注 | 不能再加注【已查证 [pokerkit#45]】 | 正确【推断：UTG 那次全下增量 14 ≥ 2，`raiseSeq` 已经加过；SB 的 +3 不改变 `raiseSeq`，BTN 的 `actedAtRaise` 等于当前值】 | ❌ | 照搬 pokerkit #45 的筹码和动作序列，断言 BTN `canRaise === false` |
| E4 | **不足额加注后的最小加注额** | 仍然以本轮最后一次完整加注为准，从当前最高注往上加。TDA 43A【已查证 [TDA15]】；多次短全下重开行动时同样如此（TDA 47B 的转述）【已查证，二手 [CP-raise]】 | 正确：`minRaiseTo = currentBet + minRaise`，不足额加注不改 `minRaise`（game.ts L140、L218）。实跑 E2 时 `minRaiseTo=310` 也印证了这一点 | ❌ | 不足额加注后断言 `minRaiseTo === currentBet + 上一次完整加注额` |
| E5 | **最小加注不能被对手的有效筹码封顶**（pokerkit #40） | 必须加满最小加注额，超出对手的部分作为未被跟注的下注退回【已查证 [pokerkit#40]】 | 正确：只按自己的筹码封顶（game.ts L140）；超出部分由 `refundUncalled` 退回 | 部分（engine.test L136 测了退款） | 单挑，BB 只有 200：断言 SB 的 `minRaiseTo` 不小于 `currentBet + minRaise` |
| E6 | **单挑盲注与位置** | 按钮位下小盲，翻前先行动，翻后最后行动。TDA 33【已查证 [TDA15]】；Robert's R3【已查证 [RRP-blinds]】；PyPokerEngine #82 和 pokerkit #24 都在这里出过错【已查证 [PPE#82]、[pokerkit#24]】 | 正确（game.ts L176–178；翻后从按钮下一位开始，L279） | ✅ engine.test L85–96 | 已有 |
| E7 | **从 3 人变成单挑时，不能有人连续两手下大盲** | TDA 33："the button may need to be adjusted to ensure no player has the big blind twice in a row"【已查证 [TDA15]】；Robert's：最近一次下过大盲的人拿按钮【已查证，转述 [TDA-forum-12925]】 | **🐞 违规（实跑）**：3 人局第 1 手庄 0、SB=1、BB=2；座位 0 离开后第 2 手庄 1、SB=1、**BB=2**，座位 2 连续两手下大盲，座位 1 连续两手下小盲。原因：`dealer = nextSeat(dealer, inHand)` 是简单的按钮移动（game.ts L166） | ❌ | `heads-up transition never posts BB twice`：3 人打一手，移除按钮位，再开一手，断言新的 BB ≠ 上一手的 BB |
| E8 | **按钮规则：移动按钮 vs 死按钮；新玩家不能在 SB 和按钮之间入局** | Robert's 两种按钮都允许；新玩家不能坐在大盲和按钮之间入局【已查证 [RRP-blinds] R1、R7】；TDA 31 规定锦标赛用死按钮，TDA 7 规定新入场者不能在 SB 和按钮之间入局【已查证 [TDA15]】 | 实际上是**移动按钮**；没有入局位置限制（game.ts L161、L166）【推断】 | ❌ | 选好规则（建议现金局用移动按钮加"等大盲"）后，测：新玩家坐在 SB 和 BTN 之间时，下一手 `inHand === false` |
| E9 | **新玩家入座时机 / 等大盲 / 补盲** | 等大盲，或者补一个大盲后立即入局。Robert's R4【已查证 [RRP-blinds]】 | 下一手**立即发牌、不用补盲**；如果座位正好轮到盲注才需要交（game.ts L161）。这样可以靠选座白玩按钮位【推断】 | ❌ | `new player waits for BB or posts`：坐在 CO 位的新玩家，下一手 `inHand === false`，或者被强制补 1BB |
| E10 | **换座逃盲** | 如果盲注还没经过新座位，可以免费换；否则要等到相同的相对位置，或者补一个大盲。Robert's R14【已查证 [RRP-blinds]】 | 两手之间可以随意换座，筹码跟着走，没有任何盲注约束（room.ts L145–157）【推断】 | ❌ | 大盲刚过的玩家换到马上要下大盲的座位前一位：断言他必须补盲或等待 |
| E11 | **多个边池 + 死钱** | 每个边池单独分。TDA 20【已查证 [TDA15]】；poker-ts #18：全下的人在后面几条街被错误地移出底池资格【已查证 [poker-ts#18]】 | 正确：资格由整手累计的 `contributed` 决定，全下不影响资格（pots.ts L12–35） | ✅ engine.test L63–70，加上 fuzz 测试的守恒检查 | 补一条：A 翻前全下，B、C 在翻后继续下注，A 赢 → A 只拿主池 |
| E12 | **奇数筹码** | 公共牌游戏里，奇数筹码给按钮左侧第一个赢家；每个边池单独处理。TDA 19、20【已查证 [TDA15]】 | 正确（pots.ts L54–60） | ✅ engine.test L71–74（只测了单个底池） | 补一条：两个底池分别有奇数筹码、赢家集合不同 |
| E13 | **未被跟注的下注退回** | 退回给下注者，不计入底池，也不算"赢"。PokerServer #7 就因为退款时机把输家标成了赢家【已查证 [PS-server#7]】 | 正确：在发下一条街和摊牌之前退回（game.ts L270、L307）；退款单独记一个 `refund` 事件，不算进 winners | ✅ engine.test L136–146（单挑） | 补多人场景：A 加注，B 再加注，A 弃牌 → B 收回差额，`winners` 里 B 的金额 = 底池（不含退款） |
| E14 | **所有人全下后自动发完** | 发完剩下的公共牌直接摊牌；有全下的摊牌中所有牌亮出（TDA 15）【已查证 [TDA15]】 | 自动发完（game.ts L275–284）；但底牌在发牌过程中不公开，发完才公开（view.ts L44） | 部分（fuzz 测试保证能结束） | 断言全下后一次调用里依次出现 flop → turn → river → result 事件，`board.length === 5` |
| E15 | **大盲全下但不足一个大盲**（例如只有 3 个筹码） | 其他人仍然要跟完整的大盲【推断：常见规则，本次没找到一手条文】 | 要求跟完整的 10（实跑：`callAmount: 10`）；多出的部分由 refund 退回 | ❌ | 构造 BB=3：断言 BTN `callAmount === 10`；BTN 跟注、SB 弃牌后，BTN 收回 7 |
| E16 | **整手牌在 `startHand` 里就结束了**（单挑，双方都因下盲注全下） | 记录要正确：开始筹码是下盲注之前的筹码。poker-ts #7 是同一类"盲注即全下"的状态机问题【已查证 [poker-ts#7]】 | **🐞 牌谱 bug（实跑）**：筹码为 [4, 8] 时，引擎本身正确，但 `HandRecorder` 在处理 `hand` 事件时用 `s.stack + s.contributed` 算开始筹码（history.ts L79），这时整手已经结算完、`contributed=0`。结果记成 seat0 start=8 end=8 net=0、seat1 start=4 end=4 net=0，**两人的净值都被记成 0** | ❌（history.test 每手前都补到 500，碰不到这个场景） | `recorder handles hand finished inside startHand`：筹码 [4, 8]，断言 `startStack` 分别等于 4 和 8，`net` 为 +4 / −4 |
| E17 | **同一手里有人破产，导致可以打下一手的人不足 2 个**（单挑里真人对机器人，机器人输光；或者 3 人局两人同时输光） | 应该进入补码流程，或者等待并提示 | **🐞 卡死（实跑）**：真人对 1 个机器人，机器人只有 1 个筹码；第 2 手结束后 `handNo` 一直停在 2，机器人筹码为 0。原因：`schedule()` 先用 `canPlayNextHand` 统计人数，不足 2 就直接 return（room.ts L337），所以 `nextHand()` 里的自动补码（L380–385）**永远执行不到**。客户端还一直显示"本手结束 · 下一手即将开始"（Table.tsx L291），而机器人没有任何补码入口 | ❌ | `room: bust in heads-up does not stall`：用短计时构造 Room，机器人筹码设为 1，等若干毫秒后断言 `handNo > 2` |
| E18 | **玩家中途离开或断线：盲注和筹码归属** | 筹码留在底池里；PokerNow 按设置决定是否继续给 away 玩家发牌【已查证 [PN-2021]】；TDA 29、30（在座、留桌规则）【已查证 [TDA15]】 | 当前这手：轮到他时等 8s，然后自动过牌或弃牌（room.ts L324），筹码归属正确。**后面的手**：照样发牌、交盲注，相当于掉线的人一直在被收盲注（game.ts L105 不看 `connected`）；真人没有离桌功能 | 部分（chaos 测试验证了守恒和续座） | 断线 N 手后断言 `sittingOut === true` 或者 `inHand === false`；离桌后账本出现 buy-out |
| E19 | **加注额必须是整数和最小单位；动作字段要校验** | 服务端必须拒绝非法输入 | `to` 有 `Number.isInteger` 校验（game.ts L215）✅；但是 **`action.kind` 没有校验**：`switch` 没有 `default` 分支（game.ts L200–224）。**🐞 实跑**：发 `{kind:"bogus"}` 返回 `ok: true`，行动权交给下一个人，`lastAction="bogus"` 被广播并写进牌谱。一个面对下注的玩家可以这样"跳过"，既不跟注也不弃牌，直到再次轮到他。server.ts L118–149 对所有消息都没有做 schema 校验（比如 `sit` 的 `seat` 传字符串 `"0"`，会让 `p.seat` 变成字符串，之后 `viewFor` 的 `i === viewerSeat` 永远不成立） | ❌ | `act rejects unknown action kind` 断言返回 `invalid_action`；`sit rejects non-integer seat` |
| E20 | **超时和重连的竞态** | 截止时间不能因为重连而延长；过期操作要被拒绝 | 正确：每个回合有固定截止时间，掉线只会缩短它（room.ts L327–332）；`turnSeq` 防止过期操作；reqId 幂等 | ✅ chaos.test（随机断线、半开连接、重复点击） | 补一个确定性的用例：在截止时间前 1ms 重连，断言截止时间不变 |
| E21 | **牌局中途加入**（poker-ts #14：中途坐下导致摊牌卡住）【已查证 [poker-ts#14]】 | 中途加入的人不参与当前这手 | 正确：`seatPlayer` 给出的是 `emptySeat`，`inHand=false`（room.ts L127） | ❌ | 牌局进行中 `join`，断言这手照常结束，新人 `inHand===false` |
| E22 | **牌力：wheel 顺子、平局**（PyPokerEngine #69 wheel 出错；poker-ts #5 平局判错）【已查证 [PPE#69]、[poker-ts#5]】 | A-2-3-4-5 是最小的顺子；平局平分底池 | 正确 | ✅ 与朴素实现对拍 2 万手，再加已知牌型排序测试 | 已有 |
| E23 | **可以过牌时能不能弃牌** | 各家产品做法不同（产品选择）【推断】 | 禁止（game.ts L202） | 部分 | 只是产品决策，不算 bug |
| E24 | **非全下摊牌时输家盖牌 / 亮牌顺序** | TDA 16A：最后一条街最后的进攻者先亮牌；16B：其他人都盖牌时，最后一个人不用亮【已查证 [TDA15]】 | 所有竞争者强制同时亮牌（game.ts L329） | ❌ | 实现 show/muck 后，测输家盖牌时 `revealed` 里没有他 |
| E25 | **服务器重启后牌局继续** | — | 正确 | ✅ restart.test | 已有 |

---

## 我认为是真 bug 的条目（按严重程度排序）

1. **E17 单挑破产后房间卡死**（room.ts L337 与 L380–385 的顺序问题）。**实跑复现**。真人对 1 个机器人时几乎必然触发；客户端还显示"下一手即将开始"，会误导玩家。
2. **E19 未知 `action.kind` 被当作合法动作**（game.ts L200–224 没有 default；server.ts 没有任何 schema 校验）。**实跑复现**。恶意客户端可以跳过行动，还能往牌谱和其他客户端注入任意 `lastAction` 字符串。
3. **E2 多次短全下累计达到完整加注却不重开行动**（game.ts L218）。**实跑复现**，与 TDA 2015 Rule 44 的字面规定不符。需要按"每个玩家上次行动时的 `currentBet`"记录，再判断他面对的累计增量是否 ≥ `minRaise`。
4. **E7 从 3 人变成单挑时有人连续两手下大盲**（game.ts L166）。**实跑复现**，违反 TDA 33。
5. **E16 盲注即全下、整手在 `startHand` 里结束时，牌谱的开始筹码和净值错误**（history.ts L79）。**实跑复现**。账本本身不受影响，因为 room 的 ledger 不依赖 HandRecorder。
6. **E18 / 表 1 #8 掉线的人永远被发牌、被收盲注**（game.ts L105）。这是设计缺口，不是代码 bug，但现实中会持续把掉线玩家的筹码输掉。

---

## 参考链接

- [TDA15] Poker TDA Rules 2015 Version 1.0 Longform（本次逐页读到 Rule 7、13–20、26–33、43、44）：https://www.pokertda.com/wp-content/uploads/2011/01/Poker-TDA-Rules-2015-Version-1.0-full-longform-PDF-1.pdf 。注意：2015 版的 Rule 44 在新版里改了编号，Card Player 称之为 Rule 47。2024 版和 2026 版只在 Dropbox 上提供，没能打开，链接在 https://www.pokertda.com/poker-tda-rules/ 。**新版是否改了措辞，未核实。**
- [RRP-blinds] Robert's Rules of Poker – Buttons and Blinds（Card Player 转载）：https://cardplayer.com/rules-of-poker/buttons-and-blinds
- [CP-cumul] Card Player 规则问答（多次短全下累计）：https://www.cardplayer.com/?p=1039436 （只看到搜索摘要，没打开原文）
- [CP-raise] Card Player "When is a raise not a raise"：https://cardplayer.com/cardplayer-poker-magazines/66494-alex-foxen-35-16/articles/24589-contracts-and-poker-when-is-a-raise-not-a-raise （只看到搜索摘要）
- [TDA-forum-6500] https://pokertda.com/forum/index.php?msg=6500 ；[TDA-forum-12925] https://www.pokertda.com/forum/index.php?msg=12925 （都只看到搜索摘要）
- [PN-club] PokerNow club features：https://pokernow.beehiiv.com/p/club-features
- [PN-2021] PokerNow Update Jan 11 2021：https://www.pokernow.com/blog/update-january-11-2021
- [PN-RIT] PokerNow Run It Twice：https://www.pokernow.com/blog/what-is-the-run-it-twice-feature
- [PN-BMC] PokerNow "run twice & spectator mode released"（只有标题）：https://buymeacoffee.com/pokernow/run-twice-spectator-mode-released
- [PN-72] https://pokernow.beehiiv.com/p/7-2-bounty-poker-now ；[PN-DB] https://pokernow.beehiiv.com/p/poker-now-double-board-poker
- [PN-MTT] https://network.pokernow.com/blog/private-poker-multi-table-tournament
- [PN-conv] PokerNow CSV → PokerStars 格式转换器：https://github.com/evolutionsoftswiss/pokernow-handhistory-converter
- [PN-ledger2] 提到 "Ledger CSV + Hand Log CSV" 的三方项目（二手）：https://github.com/eluo28/headwins-poker
- [GG-PN] PokerNews 介绍 GGPoker 功能：https://www.pokernews.com/news/2020/03/master-these-ggpoker-features-to-improve-your-online-game-36773.htm
- [GG-TB] GGPoker Time Bank Card：https://www.pokerlistings.com/news/ggpoker-rolls-out-new-time-bank-card-system-with-a-twist
- [ClubGG-PL] https://www.pokerlistings.com/poker-sites/clubgg ；[ClubGG-OI] https://www.outlookindia.com/outlook-spotlight/best-clubgg-poker-clubs-for-2024
- [WPT-PF] https://pokerfuse.com/j68j （可靠性低）
- [Lipoker-AT] https://alternativeto.net/software/lipoker/about （聚合站）
- [Replay-help] https://Replaypoker.Com/help
- [PS-rules] PokerStars 游戏规则 PDF（只看到目录）：https://s3.us-east-1.amazonaws.com/cdn.fanduel.com/PokerStars/Poker%2BGame%2BRules%2BUS+(1).pdf
- [SitOut-guide]、[Online-UI] 三方教程（不是官方）：https://betterpoker.vercel.app/learn/absolute-beginner/positions-and-table-mechanics/online-interface-basics
- [PHH] Poker Hand History 规范及论文，arXiv:2312.11753：https://phh.readthedocs.io/en/latest/related.html
- 开源仓库 issue：
  - pokerkit：[#45](https://github.com/uoftcprg/pokerkit/issues/45) 已行动过的玩家被允许对短全下再加注；[#40](https://github.com/uoftcprg/pokerkit/issues/40) 最小加注被对手有效筹码封顶；[#46](https://github.com/uoftcprg/pokerkit/issues/46) 底池资格和奇数筹码；[#24](https://github.com/uoftcprg/pokerkit/issues/24)、[#31](https://github.com/uoftcprg/pokerkit/issues/31) 单挑行动顺序
  - PyPokerEngine：[#82](https://github.com/ishikota/PyPokerEngine/issues/82) 单挑盲注和顺序；[#69](https://github.com/ishikota/PyPokerEngine/issues/69) wheel 顺子；[#63](https://github.com/ishikota/PyPokerEngine/issues/63) 向 0 筹码玩家收钱
  - poker-ts（claudijo）：[#18](https://github.com/claudijo/poker-ts/issues/18) 全下玩家丢失底池资格；[#7](https://github.com/claudijo/poker-ts/issues/7) 盲注即全下导致回合卡住；[#14](https://github.com/claudijo/poker-ts/issues/14) 中途坐下导致摊牌卡住；[#5](https://github.com/claudijo/poker-ts/issues/5) 平局判错
  - jacobhyphenated/PokerServer：[#7](https://github.com/jacobhyphenated/PokerServer/issues/7) 退款时机导致输家被标成赢家
- **查不到**：PokerNow 是否有"等大盲"和预选动作、聊天的官方说明；PokerStars 官方帮助页面（坐出、时间银行、RIT）；WPT Global 和 Lipoker 的官方功能文档；2024/2026 版 TDA 的原文。
