# X.com E2E 帖子抓取器

自动从 [X.com 首页](https://x.com/home) 抓取帖子正文与图片，保存到本地。

## 原理

1. 通过 `browser_cookie3` 从 Chrome 提取已登录的 X.com cookie
2. 使用 Playwright 打开首页，自动滚动加载
3. 拦截 X GraphQL API 响应，提取帖子文本与图片 URL
4. 将帖子保存为 Markdown 文件并下载图片到本地

## 前置要求

- Python 3 + `browser_cookie3`（提取 Chrome cookie）
- Node.js 22+
- Chrome 浏览器（需已登录 [x.com](https://x.com)）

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

帖子保存到 `output/posts/` 目录，图片保存到 `output/images/` 目录，汇总页面为 `output/index.html`。

## 配置

- `MAX_PAGES`：抓取页数（脚本内变量，默认 3）
- `SCROLLS_PER_PAGE`：每页滚动次数（默认 7）
