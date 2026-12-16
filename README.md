<p align="center">
  <img src="assets/logo.svg" width="112" height="112" alt="RuiC-MusicDock logo">
</p>

<h1 align="center">RuiC-MusicDock · iPhone 17 Apple UI 改良版</h1>

<p align="center">
  Apple Music 风格本地无损音乐 Dashboard · 专为 iPhone 17 主屏幕打造<br>
  多音源无损下载 · 歌单与 4 种播放模式 · 导入 iTunes 曲库 · 导出到 iPhone 文件 · iPhone 铃声 (.m4r) 工坊
</p>

> 基于 [HRuiCcc/RuiC-MusicDock](https://github.com/HRuiCcc/RuiC-MusicDock)（MIT 许可）深度蒸馏改良。

## iPhone 17 专属增强功能

- **Apple HIG 苹果原生风格界面**：适配 iPhone 17 灵动岛与底部安全区，支持**浅色系统分组 / 深色纯黑 OLED** 双主题、毛玻璃 5 标签底栏、悬浮迷你播放器与全屏动态封面播放页（含滚动歌词与 iOS 锁屏/灵动岛 MediaSession 控制）。
- **添加到 iPhone 主屏幕（PWA）**：内置 `manifest.webmanifest`、Service Worker 离线外壳与苹果红白音符主屏幕图标；Safari 点击「分享 → 添加到主屏幕」即全屏运行。
- **完整播放引擎与自定义歌单**：SQLite 持久化自定义歌单与「我喜欢的音乐」、待播队列管理，支持 **列表循环 / 随机播放 / 单曲循环 / 顺序播放** 四种播放模式。
- **导入 iTunes / Apple Music 音乐库**：支持单曲、多选、整张歌单或「下载后自动导入」，自动定位 macOS/Windows 的「Automatically Add to Music/iTunes」目录；安装 `ffmpeg` 后自动将 FLAC 无损转为 **Apple Lossless (ALAC `.m4a`)** 并保留封面与歌词。
- **导出到 iPhone「文件」App**：单曲支持呼出 iOS 原生分享面板（「存储到“文件”」/ AirDrop）与直链下载；支持单曲/歌单打包 `.zip`（含音频、`.lrc` 与 `.m3u8`）。
- **iPhone 铃声工坊（`.m4r` 截取与提取到电脑）**：可视化波形图点击选段、1–40 秒精准裁剪（15s / 30s / 40s 快捷预设）、片段实时循环试听、平滑淡入/淡出，一键编码为原生 `.m4r` 并提取至电脑 `<下载目录>/Ringtones/`（同时支持直接下载到当前设备）。

- **云端访问密码锁（公网安全）**：配置环境变量 `MUSICDOCK_ACCESS_KEY` 即可开启 Apple 风格锁屏鉴权（30 天记住登录），安全部署到公网供手机 5G/4G 流量随时直连。

### 脱离电脑 · iPhone 手机流量（5G/4G）随时使用（云端一键部署）

无需打开电脑，使用 **Zeabur / Render / Railway** 或任意带 Docker 的云服务器（建议选 **东京 / 新加坡** 节点）：

1. 登录 [Zeabur](https://zeabur.com) 或 [Render](https://render.com)（直接用 GitHub 账号登录，手机浏览器就能操作）。
2. 新建服务 → 选择你的 GitHub 仓库 `Andypan1986/RuiC-MusicDock-iPhone17`（自动识别内置 `ffmpeg` 的 `Dockerfile`）。
3. 在环境变量中添加：
   - `MUSICDOCK_ACCESS_KEY` = 你自己设定的访问密码（例如 `MyMusic2026`）
4. （可选）挂载持久化存储卷到 `/data`，重启不丢歌单与已下载歌曲。
5. 绑定免费生成的 `https://xxx.zeabur.app` 或 `https://xxx.onrender.com` 域名。
6. 用 **iPhone 17 Safari（手机流量即可）** 打开该 `https://` 网址 → 输入访问密码解锁 → 点击底部 **「分享」→「添加到主屏幕」**，即可脱离电脑随时使用全部功能！

### 本机电脑快速启动（供 iPhone 17 同 Wi-Fi 访问）

```bash
# 1. 安装 Python 依赖
./scripts/setup.sh            # Windows 运行 scripts\setup.bat

# 2. （推荐）安装 ffmpeg 以开启 .m4r 铃声制作与 FLAC→ALAC 无损转换
#    macOS:   brew install ffmpeg
#    Windows: winget install Gyan.FFmpeg
#    Ubuntu:  sudo apt install ffmpeg

# 3. 一键局域网启动（终端会打印 iPhone 17 访问地址）
./scripts/start_iphone.sh     # Windows 运行 scripts\start_iphone.bat
```

在 iPhone 17 的 Safari 中打开终端显示的 `http://<电脑局域网IP>:8765`，点击底部「分享」→「添加到主屏幕」即可。

---

![音乐坞首页](docs/screenshots/home.png)

音乐坞是一个本地优先的音乐工作台，macOS、Windows、Linux 都能跑。Windows 另有 **Python + FastAPI + WebView2** 桌面版：后端在本机启动，界面嵌入独立桌面窗口，不会额外打开系统浏览器；数据、曲库和设置保存在本地 SQLite。没有账号体系、云端同步或自建服务器。底层 Web 界面也可以通过浏览器访问，便于开发和调试。

## 原项目基础功能

- **多音源聚合搜索**：网易云、酷我、5sing、Audius、ccMixter、维基共享资源、Jamendo、自由音乐档案（FMA），另外可手动开启互联网档案馆（默认关闭）。
- **逐源流式返回**：哪个音源先返回就先显示，不用等最慢的那个；单源超时 12 秒，不影响其它源。
- **无损优先**：网易云通过公开聚合镜像取 FLAC（无需登录），失败自动回落官方 320K；酷我直连最高 320K；ccMixter、维基支持 FLAC/OGG 原文件。
- **真正的完整文件**：下载前校验文件头，下载后读真实时长与码率，10 秒试听片段不会被当成整首收进曲库。
- **自动归档**：文件名统一为「歌手 - 歌名」，写入标题/艺术家/专辑/封面/歌词，同时落一份 `.lrc` 和一张同名封面图（音源没封面时，按歌手 + 歌名去 iTunes 补一张）。
- **下载队列**：2 并发、实时进度、速度、取消；SSE 推送，刷新页面不丢正在跑的任务视图。
- **本地曲库**：SQLite 记录，支持筛选、Range 播放、Finder 定位、下载封面、删除文件。
- **歌单导入**：网易云、酷我、QQ 音乐公开歌单，解析后批量入队。
- **跨源歌词**：优先用歌曲所在音源，缺失时按标题与时长去网易云匹配；播放时顶部显示单行歌词条，跟着进度逐句更新，按住可以拖到任意位置，位置会记住。
- **分享式链接**：`?q=关键词` 直接打开搜索结果。
- **响应式界面**：桌面与手机都能用；手机端保留音质标记。

## 界面

| 搜索结果 | 曲库与设置 |
| --- | --- |
| ![搜索结果](docs/screenshots/search.png) | ![设置](docs/screenshots/settings.png) |

| 歌单导入 | 手机端 |
| --- | --- |
| ![歌单导入](docs/screenshots/playlist.png) | ![手机端](docs/screenshots/mobile.png) |

## 赞赏支持

<p align="center">
  <img src="assets/wechat-donate.png" width="300" alt="微信赞赏码" />
</p>

<p align="center">微信扫码赞赏</p>

## 支持音源

| 音源 | 搜索 | 下载 | 无损 | 歌词 | 歌单 | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| 网易云音乐 | ✅ | ✅ | ✅ FLAC（公开镜像） | ✅ | ✅ | 默认启用；部分版权曲目会搜索到翻唱/替代版本 |
| 酷我音乐 | ✅ | ✅ | 视曲库，最高 320K | ✅ | ✅ | 默认启用；移动端公开接口 |
| 5sing | ✅ | ✅ | 上传者音质 | — | — | 原创/翻唱/伴奏，无需登录 |
| Audius | ✅ | ✅ | — | — | — | 免费独立音乐，公开 API |
| ccMixter | ✅ | ✅ | ✅ FLAC | — | — | CC 授权，注意每首曲目的许可 |
| 维基共享资源 | ✅ | ✅ | ✅ FLAC/OGG | — | — | 公有领域 / CC 音频 |
| Jamendo | ✅ | ✅ | — | — | — | 默认启用；CC 授权独立音乐，免费流约 128–160kbps VBR |
| 自由音乐档案（FMA） | ✅ | ✅ | ✅ 部分 | — | — | 默认启用；CC 授权，多为 320K，少量无损，许可逐首不同 |
| 互联网档案馆 | ✅ | ✅ | ✅ 常有 FLAC | — | — | 默认关闭；公共版权 / 独立厂牌 / 现场录音，需能访问 archive.org |


### 海外音源

这批海外音源是对着 [musicdl](https://github.com/CharlesPikachu/musicdl) 的音源清单核对的，只接入**不需要账号、不碰 DRM、能拿到完整音频文件**的平台：

| 平台 | 接入方式 |
| --- | --- |
| Jamendo | 站内公开接口，带一个按路径现算的签名头即可，不用 client_id；有整首下载流 |
| Free Music Archive | 搜索页与曲目页都内嵌 JSON，`fileUrl` 是直链 |
| Internet Archive | 公开文件，常有 FLAC；条目检索要能访问 archive.org（默认关闭） |
| Audius / ccMixter / 维基共享资源 | 早已接入，公开 API 或直链 |

HTTP 请求统一走 `httpx`，默认读取系统代理：本机能连外网时，互联网档案馆、FMA 这些海外源会自动可用；连不上时只影响它自己，不拖累别的音源。

## Windows 桌面版

推荐直接使用 WebView2 桌面版安装包（[最新版本](https://github.com/HRuiCcc/RuiC-MusicDock/releases/latest)）。它会在独立窗口中显示界面，不再把浏览器作为主入口：

| 文件 | 说明 |
| --- | --- |
| `MusicDock-Setup-<version>.exe` | **安装版**：装到 `%LOCALAPPDATA%\Programs\MusicDock`，带开始菜单/桌面快捷方式与卸载项，可选开机自启；单用户安装，不需要管理员权限 |
| `MusicDock-<version>-portable-win64.zip` | **绿色版**：解压后双击 `MusicDock.exe` 直接用，不写注册表 |

启动桌面版后，程序会先在本机启动 FastAPI 服务，等待健康检查通过后再创建 WebView2 窗口。点击窗口关闭按钮会隐藏到 Windows 通知区域（系统托盘），后台服务继续运行；通过托盘菜单的「退出音乐坞」才会正常关闭窗口并停止本实例启动的服务。如果默认端口被占用，会自动尝试后续空闲端口。

开发者构建免安装目录版：双击 `packaging\\build_dist.bat`，产物为 `dist\\MusicDock\\MusicDock.exe`；它不会调用 Inno Setup，也不会生成安装程序。
自己打包的方法见 [docs/WINDOWS.md](docs/WINDOWS.md#五构建-windows-发行版)。

## 发行包

Windows 桌面发行包由 PyInstaller 打包，并使用 WebView2 Runtime 渲染界面；macOS 版由 `packaging/build_macos.sh` 打包。

| 平台 | 文件 | 说明 |
| --- | --- | --- |
| Windows 安装版 | `MusicDock-Setup-*.exe` | 安装到当前用户目录，提供开始菜单/桌面快捷方式 |
| Windows 绿色版 | `MusicDock-*-portable-win64.zip` | 解压后运行，不需要安装 |
| macOS（Apple Silicon） | `MusicDock-*-macOS-arm64.dmg` | 打开后把 `MusicDock` 拖进 `Applications` |
| macOS 绿色版 | `MusicDock-*-macOS-arm64.zip` | 解压后双击 `MusicDock.app` |

桌面版依赖 Microsoft Edge WebView2 Runtime。Windows 10/11 通常已具备该运行时；若启动时提示缺失，请安装 [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。

macOS 版没有做 Apple 公证：首次打开会被 Gatekeeper 拦下，右键点 `MusicDock` → 打开即可；也可以在终端执行 `xattr -dr com.apple.quarantine /Applications/MusicDock.app`。

自行构建：Windows 见 [docs/WINDOWS.md](docs/WINDOWS.md)；macOS 跑 `./packaging/build_macos.sh`（需要命令行工具里的 `codesign` / `hdiutil`），细节见 [docs/MACOS.md](docs/MACOS.md)。

## 快速开始

环境要求：Windows 10/11、macOS、Linux，Python 3.11+。不需要 ffmpeg，也不需要 Node.js。

### 一键安装

macOS / Linux：

```bash
cd RuiC-MusicDock
./scripts/setup.sh
./scripts/start.sh
```

Windows（双击或在终端执行都行）：

```bat
cd RuiC-MusicDock
scripts\setup.bat
scripts\start.bat
```

也可以双击仓库根目录的 `MusicDock.bat` 启动浏览器调试入口；若要运行独立桌面窗口，请使用桌面版构建产物。
Windows 上的适配细节、实测记录与排错，见 [docs/WINDOWS.md](docs/WINDOWS.md)。

打开 <http://127.0.0.1:8765>。

### 手动安装

macOS / Linux：

```bash
python3.12 -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"
musicdock serve
```

Windows（PowerShell）：先执行以下 UTF-8 初始化，再运行后续命令；也可以直接使用上面的一键脚本。

```powershell
$utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8
$OutputEncoding = $utf8
$PSDefaultParameterValues['*:Encoding'] = 'utf8'

py -3.12 -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -e ".[dev]"
musicdock serve
```

`musicdock serve` 启动本地 Web 服务，默认会打开浏览器；不想自动打开就加 `--no-open`。桌面窗口入口为 `packaging/musicdock_webview_app.py`。

### 登录自启

macOS：

```bash
./scripts/install_launchd.sh
```

会写入 `~/Library/LaunchAgents/com.ruic.musicdock.plist`，以后登录即启动，崩溃自动拉起。取消：

```bash
./scripts/uninstall_launchd.sh
```

Windows（计划任务，登录即启动，失败自动重试）：

```bat
scripts\install_windows.bat
```

取消：

```bat
scripts\uninstall_windows.bat
```

日志在 `%USERPROFILE%\.musicdock\musicdock.log`。

默认只监听 `127.0.0.1`，不要直接暴露到公网。这是一个单用户本地工具，没有鉴权。

## 命令行

```bash
# 终端搜索（默认只搜 8 个默认音源）
musicdock search "晴天 周杰伦"

# 搜索并下载第一条结果
musicdock download "晴天 周杰伦"

# 指定音源、序号、音质
musicdock search "lofi" --sources audius,ccmixter
musicdock download "eyewall" --sources ccmixter --index 1 --quality lossless

# 启动服务
musicdock serve --port 8765
```

`download` 的质量参数：`lossless`（默认，无损优先）、`best`（同前）、`standard`（标准音质）。

## 无损是怎么拿到的

网易云的 FLAC 走公开聚合镜像 `GD 音乐台` 的无登录接口；这条链路拿不到时，自动回落到网易云官方播放地址的 320K，再不行才用官方外链的 128K。三条链路都失败才会报错。

```text
公开镜像 FLAC → 官方播放地址 320K → 官方外链 128K
```

- 镜像对并发敏感，代码里做了串行化、短缓存（6 分钟）和 503 退避。
- 设置页可以一键关闭镜像；关闭后只走官方公开接口，最高 320K。
- 不登录、不携带账号 Cookie、不破解 DRM、不绕过付费墙。没有公开音源的曲目会明确失败。
- 下载完成前用 `mutagen` 读真实时长，并检查码率与文件头；试听片段会被丢弃。

## ⚙️ 工作原理

```mermaid
flowchart LR
    U["浏览器 / CLI"] --> API["FastAPI<br/>搜索 · 下载 · 曲库 · SSE"]
    API --> S["聚合搜索<br/>asyncio 并发 + 单源超时"]
    S --> N["网易云<br/>官方搜索 + 播放地址"]
    S --> K["酷我<br/>r.s 搜索 + mobi 接口"]
    S --> F["5sing / Audius / ccMixter<br/>维基 / Jamendo / FMA"]
    S --> I["互联网档案馆<br/>条目检索 + 文件清单"]
    S --> Q["QQ / 酷狗<br/>搜索可用，直链受限"]
    N --> D{"需要无损?"}
    D -- "是" --> M["公开聚合镜像<br/>FLAC 直链"]
    D -- "否 / 镜像失败" --> O["官方公开接口<br/>320K / 128K"]
    M --> DL["下载管理器<br/>并发 · 进度 · 取消"]
    O --> DL
    K --> DL
    F --> DL
    I --> DL
    Q --> DL
    DL --> V["完整文件校验<br/>时长 / 码率 / 文件头"]
    V --> T["写标签 + 封面 + 歌词<br/>SQLite 曲库"]
    T --> L["本地文件<br/>Web 曲库播放"]
```

### 核心链路

1. **并发搜索**：每个音源一个协程，`asyncio.wait_for` 限制 12 秒，结果用 SSE 逐源推送；前端先渲染快的源，再逐步补齐。
2. **统一模型**：所有音源都归一成 `Track`（音源、ID、标题、歌手、专辑、时长、封面、可用音质），音质只保留 `flac / 320k / 192k / 128k` 四档。
3. **解析直链**：下载时才解析真实地址，客户端只回传 `uid`；各站内部参数（hash、vkey 等）留在服务端缓存里。
4. **完整性校验**：下载到临时文件后检查首字节容器格式、实际时长和码率，再决定是否入库；不完整或试听片段直接丢弃。
5. **归档**：写 ID3/FLAC/MP4/Vorbis 标签，嵌入封面和歌词，生成同名 `.lrc` 与封面图，最后写入 SQLite 并通知前端刷新曲库。

## 项目结构

```text
RuiC-MusicDock/
├── musicdock/
│   ├── api.py            # FastAPI 路由与 SSE
│   ├── search.py         # 聚合搜索、缓存、逐源流式返回
│   ├── download.py       # 下载队列、进度、校验、归档
│   ├── playlist.py       # 网易云 / 酷我 / QQ 歌单解析
│   ├── cover.py          # 封面取图、补齐与落盘
│   ├── lyrics.py         # 歌词与跨源兜底匹配
│   ├── tagging.py        # 标签、封面、歌词写入
│   ├── library.py        # SQLite 曲库与设置
│   ├── models.py         # Track / AudioTarget
│   ├── quality.py        # 音质归一化
│   └── sources/          # 十一个音源适配器 + 公开镜像
├── web/                  # 无构建步骤的 Web 前端（由 WebView2 展示）
├── tests/                # 42 个单元/API 测试
├── scripts/              # 安装、启动、launchd / Windows 计划任务
├── docs/screenshots/
└── assets/
```

## API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/search?q=&sources=&limit=` | 一次性聚合搜索 |
| GET | `/api/search/stream?...` | SSE 逐源返回 |
| GET | `/api/lyrics/{uid}` | 歌词（含跨源兜底） |
| GET | `/api/preview/{uid}` | 试听代理，透传 Range |
| POST | `/api/downloads` | 入队，body `{items:[{uid}], quality}` |
| GET | `/api/downloads` | 活动任务 + 最近完成 |
| DELETE | `/api/downloads/{job_id}` | 取消任务 |
| GET | `/api/events` | SSE 下载/曲库事件 |
| GET | `/api/library?q=&limit=` | 本地曲库 |
| GET | `/api/library/{id}/stream` | 本地播放，支持 Range |
| GET | `/api/library/{id}/cover` | 下载专辑封面（优先读内嵌，其次远程） |
| GET | `/api/library/{id}/lyrics` | 本地歌词（同名 .lrc → 内嵌标签 → 在线兜底） |
| POST | `/api/library/{id}/reveal` | 在 Finder 中显示 |
| DELETE | `/api/library/{id}?delete_file=true` | 删除记录与文件 |
| POST | `/api/playlist` | 解析歌单，body `{url}` |
| GET/PUT | `/api/settings` | 设置读写 |
| GET | `/api/health` | 健康检查 |

交互式文档：`http://127.0.0.1:8765/docs`。

## 配置

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `MUSICDOCK_HOME` | `~/.musicdock`（Windows：`%USERPROFILE%\.musicdock`） | 数据库、缓存、日志目录 |
| `MUSICDOCK_MUSIC_DIR` | `~/Music/MusicDock` | 默认下载目录（设置页可改） |
| `MUSICDOCK_HOST` | `127.0.0.1` | 监听地址 |
| `MUSICDOCK_PORT` | `8765` | 监听端口 |
| `MUSICDOCK_MIRRORS` | `1` | 设为 `0` 关闭公开无损镜像 |

运行期设置：保存目录、并发数（1–4，重启生效）、默认音质、无损镜像开关。

## 测试

```bash
source .venv/bin/activate
pytest -q
```

当前 46 项测试覆盖音质归一、文件名清洗（含 Windows 保留名）、歌单识别、设置读写、Range 播放、删除文件、下载参数校验、封面格式识别与落盘、歌词文件读取、跨平台文件管理器命令，以及三个海外音源的解析逻辑（Jamendo 取流顺序、FMA 行内 JSON 与封面、互联网档案馆文件筛选与码率估算）。

## 已知边界

- 网易云、QQ 音乐的版权曲目并不总是能搜到原版；没有公开音源的曲目会明确失败，不会伪造成功。
- 网易云无损依赖公开聚合镜像，第三方接口可能临时 503 或失效；已做重试与回落，但无法保证长期稳定。
- QQ 音乐、酷狗仍内置但默认关闭：未登录时大部分曲目没有公开直链，失败率明显偏高，所以没有列进上面的音源表。
- Jamendo 只给约 128–160kbps 的免费 VBR 流，没有无损；FMA、Jamendo 的曲目许可逐首不同（部分禁止商用或改编），下载前请核对该曲目页。
- 互联网档案馆默认关闭：检索要访问 archive.org，国内网络通常需要代理；MP3 码率随条目不同，界面按文件大小与时长估算。
- 歌单解析上限 300 首（网易云）。
- 单用户本地应用，没有登录鉴权；不要暴露到公网。
- 「在文件管理器中显示」按平台走：macOS 用 Finder、Windows 调 Shell 接口
  `SHOpenFolderAndSelectItems` 在资源管理器里选中文件、Linux 用 xdg-open；
  都没有时提示不支持。（Windows 上不拼 `explorer /select,` 命令行：路径带空格时窗口都
  开不出来，不带空格时只开目录不选中，见 [docs/WINDOWS.md](docs/WINDOWS.md)。）
- Windows 默认受 260 字符路径限制：下载目录太深 + 歌名太长时可能写入失败，建议把下载目录放在 `D:\Music\MusicDock` 这类短路径。

## 致谢

- 感谢 GD 音乐台提供的公开聚合接口，以及网易云、酷我、5sing、Audius、ccMixter、维基共享资源、Jamendo、Free Music Archive、Internet Archive 等平台。
- 界面图标为项目内自绘 SVG，无外部图标依赖。
- Windows WebView 桌面端与安装包构建流程由 [@songllluv](https://github.com/songllluv) 贡献（[PR #5](https://github.com/HRuiCcc/RuiC-MusicDock/pull/5)）：pywebview 独立窗口、系统托盘、PyInstaller / Inno Setup 打包，以及 WebView2 Runtime 的检测与自动安装。

## 许可

[MIT](LICENSE)。音乐版权归各权利方所有；本项目只聚合公开可访问的接口，不存储、不分发任何音频内容。
