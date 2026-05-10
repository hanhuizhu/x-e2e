# X.com E2E 帖子抓取器

自动从 [X.com 首页](https://x.com/home) 抓取帖子正文与图片，保存到本地。

## 原理

1. **Cookie 复用** — 通过 `browser_cookie3` 从 Chrome 提取已登录的 X.com cookie，无需手动传参
2. **Playwright 自动化** — 打开首页，等待时间线加载，自动滚动加载更多内容
3. **网络监听** — 拦截 `HomeTimeline` GraphQL API 响应，从 JSON 中递归提取帖子（`full_text` + `media_url_https`），支持 retweet 展开
4. **数据落盘** — 每篇帖子存为 `.md` 文件，图片下载到本地，生成 `index.html` 汇总页

## 目录结构

```
x-e2e/
├── scripts/
│   ├── e2e.mjs               # 主 E2E 脚本
│   ├── extract_cookies.py    # Chrome cookie 提取
│   ├── debug.mjs             # 调试：分析 API 响应结构
│   └── debug2.mjs            # 调试：用户数据字段探查
├── output/                   # 输出目录（自动创建）
│   ├── posts/                # 帖子 markdown 文件
│   ├── images/               # 下载的图片
│   └── index.html            # 汇总浏览页面
├── package.json
└── README.md
```

## 前置要求

- **Python 3** + `browser-cookie3`（提取 Chrome cookie）
- **Node.js 22+**
- **Chrome 浏览器**（需已登录 [x.com](https://x.com)）

## 安装

```bash
npm install
pip3 install browser-cookie3
```

## 使用

```bash
# 运行 E2E（会自动打开浏览器窗口）
node scripts/e2e.mjs
```

运行时会：
1. 从 Chrome 提取 x.com cookie
2. 打开 `https://x.com/home` 浏览器窗口
3. 自动滚动加载 3 页时间线
4. 拦截 API 响应提取帖子文字和图片
5. 保存到 `output/` 目录

## 调试笔记

X.com 的 GraphQL API 中，用户数据位于 `core.user_results.result.core`（而非旧版的 `legacy`）：

```
userRes.core = {"screen_name": "xxx", "name": "xxx"}
```

图片媒体支持 `photo`、`video`、`animated_gif` 三种类型。

## 配置

| 参数 | 默认值 | 说明 |
|------|--------|------|
| `MAX_PAGES` | 3 | 抓取页数 |
| `SCROLLS_PER_PAGE` | 7 | 每页滚动次数 |

## 输出格式

```
output/
├── posts/batch_<ts>/
│   ├── 001_<tweet_id>.md     # 帖子 Markdown（含作者、时间、链接、正文、图片引用）
│   ├── 002_<tweet_id>.md
│   └── ...
├── images/
│   ├── <tweet_id>_1.jpg      # 下载的图片
│   └── ...
├── index.html                # 可视化汇总页
└── screenshot.png            # 页面截图
```
