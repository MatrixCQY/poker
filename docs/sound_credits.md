# 音效素材来源与授权清单

本项目 `packages/client/public/sfx/` 下的所有预录音频均选用 **CC0 1.0 Universal (Public Domain)** 开源真实拟音（Foley）素材，可自由商用、修改与再分发。所有素材均经过 `ffmpeg` 裁剪前导静音、分层混音精修、淡入淡出防咔哒与统一单声道 44.1 kHz MP3 转码。

## 素材包来源

1. **Kenney — Casino Audio & Impact Sounds (v1.0)**
   - 原作者：Kenney Vleugels (https://kenney.nl)
   - 来源页面：https://kenney.nl/assets/casino-audio 、https://kenney.nl/assets/impact-sounds （镜像：https://github.com/iwenzhou/kenney ）
   - 授权协议：CC0 1.0 Universal
2. **Ben Burnes (Abstraction Music) — Micro Packs & Bottle Plops**
   - 原作者：Ben Burnes (https://abstractionmusic.com)
   - 子包：`bb - Bottle Plops (Apr 2021)`、`Micro Pack - CaptSubtle - Melon`、`Micro Pack - Organic Wooshes`、`BB_2HTC Samples Vol 4`
   - 来源镜像：https://github.com/lavenderdotpet/CC0-Public-Domain-Sounds
   - 授权协议：CC0 1.0 Universal（见各包 `_README.txt`）
3. **Rubberduck — CC0 Sound Effects Packs**
   - 子包：`25-CC0-mud-sfx`、`40-cc0-water-splash-slime-sfx`、`100-CC0-SFX`、`100-CC0-wood-metal-SFX`、`100-cc0-sfx-2`、`25-CC0-bang-sfx`、`75-cc0-breaking-falling-hit-sfx`、`80-CC0-RPG-SFX`
   - 来源镜像：https://github.com/lavenderdotpet/CC0-Public-Domain-Sounds
   - 授权协议：CC0 1.0 Universal（仓库根 `LICENSE`）
4. **Wyzowl — SFX Kit**
   - 原作者：Wyzowl
   - 来源仓库：https://github.com/wyzowl/sfx-kit
   - 授权协议：CC0 1.0 Universal（仓库根 `LICENSE`）
5. **Wikimedia Commons — Sandermotions Applause**
   - 原作者：Sandermotions
   - 来源页面：https://commons.wikimedia.org/wiki/File:277021_sandermotions_applause-2.wav
   - 授权协议：CC0 1.0 Universal

## 文件逐一映射表（共 38 个 MP3）

| 本地文件 | 对应音效 | 原始素材文件名与分层 | 来源包 | 授权 |
|---|---|---|---|---|
| `chip_1..3.mp3` | `sfx.chip` | `chipLay1.ogg`、`chipLay2.ogg`、`chipsCollide1.ogg` | Kenney Casino Audio | CC0 1.0 |
| `win_chips_1..2.mp3` | `sfx.win` | `chipsStack2/4/5/6.ogg` + `chipsCollide1/2/3.ogg` 多筹码堆混音 | Kenney Casino Audio | CC0 1.0 |
| `card_1..3.mp3` | `sfx.card` | `cardPlace1.ogg`、`cardPlace2.ogg`、`cardPlace4.ogg` | Kenney Casino Audio | CC0 1.0 |
| `fold_1..2.mp3` | `sfx.fold` | `cardSlide2.ogg`、`cardSlide4.ogg` | Kenney Casino Audio | CC0 1.0 |
| `check_1..3.mp3` | `sfx.check` | `impactWood_medium_000..002.ogg`（绒布桌面低通） | Kenney Impact Sounds | CC0 1.0 |
| `toss_1..3.mp3` | `fxSfx.toss`（普通） | `Classic Swish 1.wav`、`Classic Swish 2.wav`、`Gentle Swish.wav` | Ben Burnes Organic Wooshes | CC0 1.0 |
| `fuse_1..2.mp3` | `fxSfx.toss(4)`（炸弹导火索） | `fw_01.ogg`、`fw_loop.ogg` | Rubberduck 25-CC0-bang-sfx | CC0 1.0 |
| `tomato_1..2.mp3` | `fxSfx.hit(0)` 🍅 番茄 | `Slap the Melon 1/2.wav` + `Rip and Tear 1/2.wav` + `splash_01/02.ogg` + `Uncomfortable Gooshy Sounds 1/2.wav` | Ben Burnes / Rubberduck | CC0 1.0 |
| `egg_1..2.mp3` | `fxSfx.hit(1)` 🥚 鸡蛋 | `wood_cracking_01/02.ogg` + `click-snap-firm/medium.wav` + `slime_01/03.ogg` + `Uncomfortable Gooshy Sounds 1/2.wav` | Rubberduck / Wyzowl / Ben Burnes | CC0 1.0 |
| `rose_1..2.mp3` | `fxSfx.hit(2)` 🌹 玫瑰 | `notification-success-pluck.wav` + `notification-success-flourish.wav`、`Flow State - Pluck Guitar.wav` | Wyzowl / Ben Burnes | CC0 1.0 |
| `cheers_1..2.mp3` | `fxSfx.hit(3)` 🍺 干杯 | `sfx100v2_glass_01/02.ogg`、`foley-glass-touch.wav` + `splash_03.ogg` + `bubble_01.ogg` / `loop_bubbles_1.ogg` | Rubberduck / Wyzowl | CC0 1.0 |
| `bomb_1..2.mp3` | `fxSfx.hit(4)` 💣 炸弹 | `explosion.ogg` + `cannon_01/02.ogg` + `boom-hit-strong.wav` + `bass-sub-drop-short.wav` | Rubberduck / Wyzowl | CC0 1.0 |
| `applause_1..2.mp3` | `fxSfx.hit(5)` 👏 鼓掌 | `celebration-applause-small.wav`、`277021_sandermotions_applause-2.wav` | Wyzowl / Wikimedia Commons | CC0 1.0 |
| `kiss_1..2.mp3` | `fxSfx.hit(6)` 💋 飞吻 | `Plop - Airy 1/2.wav` + `pop-medium-out.wav` / `pop-small-out.wav` | Ben Burnes / Wyzowl | CC0 1.0 |
| `poop_1..3.mp3` | `fxSfx.hit(7)` 💩 稀屎 | `Plop - Sputter 1/2/3.wav` + `Unimaginably Uncomfortable Gooshy Sounds 1/2/3.wav` + `mud_01/02/04.ogg` + `slime_02.ogg` + `Plop - Viscous 1/2.wav` / `props-drip.wav` / `plop_01/02.ogg` | Ben Burnes / Rubberduck / Wyzowl | CC0 1.0 |
| `coins_1..3.mp3` | `fxSfx.hit(8)` 🪙 打赏 | `money-coin-drop.wav`、`money-coin-stack.wav`、`money-coin-spin.wav` + `item_coins_01/02.ogg` | Wyzowl / Rubberduck | CC0 1.0 |

## 物理建模 / 声学合成部分

以下音效由 `packages/client/src/sound.ts` 使用 Web Audio API 实时物理建模与共振峰合成生成（零方波，起音 ≥ 3 ms，统一经过房间混响与高频柔化母线）：

- `sfx.turn`（轮到你）：玫瑰木马林巴琴 (Marimba) 模态合成（`[1.0, 3.98, 9.2]` 谐波模态 + 毛线槌瞬态，D4 → A4）
- `sfx.win` 底层点缀：Karplus–Strong 尼龙弦和弦（叠在 `win_chips` 真实筹码堆之下）
- `fxSfx.emote(0..9)`（😂😎🤔😭😡👍🙏🔥😴🤡）：Rosenberg 声门脉冲 + 并联三阶元音共振峰滤波器组、空心木质模态音（👍）、低通火焰噼啪（🔥）与双簧橡胶喇叭腔共振（🤡）
