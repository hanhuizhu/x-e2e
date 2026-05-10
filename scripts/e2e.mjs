// @ts-check
import { chromium } from 'playwright';
import { execSync } from 'child_process';
import { fileURLToPath } from 'url';
import path from 'path';
import fs from 'fs';
import https from 'https';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUTPUT_DIR = path.join(__dirname, '..', 'output');
const IMG_DIR = path.join(OUTPUT_DIR, 'images');
const POSTS_DIR = path.join(OUTPUT_DIR, 'posts');
const MAX_PAGES = 3;
const SCROLLS_PER_PAGE = 7;
const SCROLL_TIMES = MAX_PAGES * SCROLLS_PER_PAGE;

// ── Cookie 提取 ──────────────────────────────────────────

function getCookies(domain = 'x.com') {
  const script = path.join(__dirname, 'extract_cookies.py');
  const raw = execSync(`python3 "${script}" "${domain}"`, { encoding: 'utf-8' });
  return JSON.parse(raw);
}

function toPlaywrightCookies(cookies) {
  // X.com 使用多域名 cookie，分发到对应的 domain
  const result = [];
  const domains = ['.x.com', '.twitter.com'];
  for (const [name, value] of Object.entries(cookies)) {
    for (const domain of domains) {
      result.push({
        name,
        value,
        domain,
        path: '/',
        httpOnly: false,
        secure: true,
        sameSite: 'Lax',
      });
    }
  }
  return result;
}

// ── 图片下载 ──────────────────────────────────────────

function downloadImage(url, filePath) {
  return new Promise((resolve, reject) => {
    https.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Referer: 'https://x.com/',
      },
    }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        downloadImage(res.headers.location, filePath).then(resolve).catch(reject);
        return;
      }
      if (res.statusCode !== 200) {
        reject(new Error(`HTTP ${res.statusCode} for ${url}`));
        return;
      }
      const ext = (res.headers['content-type']?.split('/')[1] || 'jpg').split(';')[0];
      const finalPath = filePath.includes('.') ? filePath : `${filePath}.${ext}`;
      const file = fs.createWriteStream(finalPath);
      res.pipe(file);
      file.on('finish', () => file.close(resolve));
      file.on('error', reject);
    }).on('error', reject);
  });
}

// ── 从 X GraphQL 响应递归提取帖子 ──────────────────────

function extractTweetsFromResponse(json, seenIds, collected) {
  if (!json || typeof json !== 'object') return;

  if (json.__typename === 'Tweet' && json.legacy && json.rest_id) {
    const id = json.rest_id;
    if (seenIds.has(id)) return;
    seenIds.add(id);

    const legacy = json.legacy;
    const text = legacy.full_text || legacy.text || '';

    // 图片媒体：优先 extended_entities，再 fallback entities
    const media = legacy.extended_entities?.media || legacy.entities?.media || [];
    const images = media
      .filter(m => m.type === 'photo' || m.type === 'video' || m.type === 'animated_gif')
      .map(m => m.media_url_https || m.media_url)
      .filter(Boolean);

    // 如果是 retweet，取原帖内容
    const retweetedStatus = legacy.retweeted_status;
    let finalText = text;
    let finalImages = images;
    if (retweetedStatus) {
      finalText = retweetedStatus.full_text || retweetedStatus.text || text;
      const rtMedia = retweetedStatus.extended_entities?.media || retweetedStatus.entities?.media || [];
      finalImages = rtMedia
        .filter(m => m.type === 'photo' || m.type === 'video' || m.type === 'animated_gif')
        .map(m => m.media_url_https || m.media_url)
        .filter(Boolean);
    }

    const userResult = json.core?.user_results?.result;
    const author = userResult?.core?.screen_name || userResult?.legacy?.screen_name || 'unknown';

    collected.push({
      id,
      text: finalText,
      author,
      images: finalImages,
      url: `https://x.com/i/web/status/${id}`,
      time: legacy.created_at,
    });
    return;
  }

  // 递归遍历
  for (const val of Object.values(json)) {
    if (Array.isArray(val)) {
      for (const item of val) {
        extractTweetsFromResponse(item, seenIds, collected);
      }
    } else if (val && typeof val === 'object') {
      extractTweetsFromResponse(val, seenIds, collected);
    }
  }
}

// ── 保存帖子 ──────────────────────────────────────────

async function savePosts(posts) {
  const timestamp = Date.now();
  const postsDir = path.join(POSTS_DIR, `batch_${timestamp}`);
  fs.mkdirSync(postsDir, { recursive: true });

  let savedCount = 0;
  let imgCount = 0;

  for (let i = 0; i < posts.length; i++) {
    const post = posts[i];
    if (!post.text && post.images.length === 0) continue;

    // Markdown 帖子文件
    const content = [
      `# 帖子 #${i + 1}`,
      `- **作者**: @${post.author}`,
      `- **时间**: ${post.time || '未知'}`,
      `- **链接**: ${post.url}`,
      `- **图片**: ${post.images.length} 张`,
      '',
      '---',
      '',
      post.text || '(无文本内容)',
      '',
      '---',
      ...(post.images.length > 0
        ? ['', '## 图片', '', ...post.images.map((_, j) => `![图片 ${j + 1}](../images/${post.id}_${j + 1}.jpg)`) ]
        : []),
    ].join('\n');

    const fileName = `${String(i + 1).padStart(3, '0')}_${post.id}.md`;
    fs.writeFileSync(path.join(postsDir, fileName), content, 'utf-8');
    savedCount++;

    // 下载图片
    for (let j = 0; j < post.images.length; j++) {
      const imgPath = path.join(IMG_DIR, `${post.id}_${j + 1}`);
      try {
        await downloadImage(post.images[j], imgPath);
        imgCount++;
        process.stdout.write('.');
      } catch (err) {
        // 单张图片下载失败不影响整体
      }
    }
  }

  return { savedCount, imgCount, postsDir };
}

// ── 生成汇总页面 ──────────────────────────────────────────

function generateSummary(posts, stats) {
  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>X E2E 结果 - ${new Date().toLocaleString()}</title>
<style>
  body { font: 14px/1.6 -apple-system, sans-serif; max-width: 800px; margin: 20px auto; padding: 0 16px; }
  h1 { border-bottom: 2px solid #eee; padding-bottom: 8px; }
  .post { border: 1px solid #e1e8ed; border-radius: 12px; padding: 16px; margin-bottom: 16px; }
  .post .meta { color: #536471; font-size: 13px; margin-bottom: 8px; }
  .post .text { white-space: pre-wrap; word-wrap: break-word; margin-bottom: 12px; }
  .post .images img { max-width: 200px; max-height: 200px; margin: 4px; border-radius: 8px; border: 1px solid #eee; }
  .post .images { display: flex; flex-wrap: wrap; }
  .stats { background: #f7f9fa; border-radius: 8px; padding: 12px 16px; margin-bottom: 20px; }
</style>
</head>
<body>
<h1>X E2E 抓取结果</h1>
<div class="stats">
  <p>共 <strong>${stats.total}</strong> 篇帖子 · 下载 <strong>${stats.images}</strong> 张图片 · 时间: ${stats.time}</p>
</div>
${posts.map((post, i) => `
<div class="post">
  <div class="meta">@${post.author} · <a href="${post.url}" target="_blank">${post.id}</a>${post.time ? ' · ' + post.time : ''}</div>
  <div class="text">${escapeHtml(post.text || '(无文本)')}</div>
  <div class="images">${post.images.map((_, j) => `<img src="../images/${post.id}_${j + 1}.jpg" alt="" loading="lazy">`).join('')}</div>
</div>`).join('\n')}
</body>
</html>`;

  fs.writeFileSync(path.join(OUTPUT_DIR, 'index.html'), html, 'utf-8');
}

function escapeHtml(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// ── 主流程 ──────────────────────────────────────────

async function main() {
  const domain = 'x.com';

  // 1. 提取 cookie
  console.log(`正在提取 ${domain} 的 cookie...`);
  const rawCookies = getCookies(domain);
  if (rawCookies.error) {
    console.error(`失败: ${rawCookies.error}`);
    process.exit(1);
  }
  console.log(`成功提取 ${Object.keys(rawCookies).length} 个 cookie`);

  // 2. 创建目录
  fs.mkdirSync(IMG_DIR, { recursive: true });
  fs.mkdirSync(POSTS_DIR, { recursive: true });

  // 3. 启动浏览器
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  });

  // 4. 注入 cookie
  const pwCookies = toPlaywrightCookies(rawCookies);
  await context.addCookies(pwCookies);

  const page = await context.newPage();

  // 5. 监听网络：捕获 GraphQL API 中的帖子数据
  const seenIds = new Set();
  /** @type {Array<{id:string,text:string,author:string,images:string[],url:string,time:string}>} */
  const allPosts = [];
  let pageLoadedBatches = 0;

  page.on('response', async response => {
    const url = response.url();
    // 只处理 X 的 GraphQL 时间线 API
    if (!url.includes('/i/api/graphql/')) return;
    if (!url.includes('Timeline') && !url.includes('Home')) return;

    try {
      const json = await response.json();
      const before = allPosts.length;
      extractTweetsFromResponse(json, seenIds, allPosts);
      const gained = allPosts.length - before;
      if (gained > 0) {
        pageLoadedBatches++;
        console.log(`  📡 API 响应: 捕获 ${gained} 条帖子 (累计 ${allPosts.length})`);
      }
    } catch {
      // 非 JSON 或无法解析的响应，跳过
    }
  });

  // 6. 打开 X Home
  // X.com 有 WebSocket/SSE 长连接，waitUntil: 'networkidle' 会超时
  console.log('\n正在打开 https://x.com/home ...');
  await page.goto('https://x.com/home', { waitUntil: 'load', timeout: 90000 });
  console.log(`当前页面: ${page.url()}`);

  // 等待首页内容充分加载（等待时间线 DOM 出现）
  try {
    await page.waitForSelector('[data-testid="primaryColumn"]', { timeout: 15000 });
    await page.waitForSelector('[data-testid="tweet"]', { timeout: 10000 });
    console.log('✅ 已登录，时间线加载成功');
  } catch {
    console.warn('⚠️  可能未登录成功或页面结构有变化，等待 5 秒让页面继续加载...');
    await page.waitForTimeout(5000);
  }

  console.log(`\n当前捕获: ${allPosts.length} 条帖子`);

  // 7. 滚动加载更多（模拟 3 页）
  console.log(`\n开始滚动加载，目标 ${MAX_PAGES} 页 (${SCROLL_TIMES} 次滚动)...`);
  for (let i = 0; i < SCROLL_TIMES; i++) {
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(2500);

    if ((i + 1) % SCROLLS_PER_PAGE === 0) {
      const currentPage = Math.floor((i + 1) / SCROLLS_PER_PAGE);
      console.log(`  [第 ${currentPage} 页] 滚动 ${i + 1}/${SCROLL_TIMES}，帖子 ${allPosts.length} 条`);

      if (currentPage >= MAX_PAGES) {
        console.log('  已加载 3 页，停止滚动');
        await page.waitForTimeout(3000); // 等最后一波网络请求完成
        break;
      }
    }
  }

  console.log(`\n✅ 网络监听完成`);
  console.log(`共捕获 ${allPosts.length} 条帖子，来自 ${pageLoadedBatches} 个 API 响应`);

  // 8. 保存 && 下载
  if (allPosts.length === 0) {
    console.log('\n⚠️  未从网络捕获到帖子数据');
    console.log('尝试从页面 DOM 提取可见帖子...');

    const domPosts = await page.evaluate(() => {
      const articles = document.querySelectorAll('[data-testid="tweet"]');
      return Array.from(articles).map((el, i) => {
        const textEl = el.querySelector('[data-testid="tweetText"]');
        const text = textEl?.textContent || '';
        const imgEls = el.querySelectorAll('img[src*="media"]');
        const images = Array.from(imgEls).map(img => img.src).filter(Boolean);
        const authorEl = el.querySelector('[data-testid="User-Name"] a');
        const author = authorEl?.textContent?.replace('@', '')?.split(/\s/)?.[0] || 'unknown';
        return {
          id: `dom_${Date.now()}_${i}`,
          text,
          author,
          images,
          url: '',
          time: '',
        };
      });
    });

    console.log(`DOM 提取到 ${domPosts.length} 条帖子`);
    for (const post of domPosts) {
      if (!seenIds.has(post.id)) {
        seenIds.add(post.id);
        allPosts.push(post);
      }
    }
  }

  if (allPosts.length === 0) {
    console.log('\n❌ 未获取到任何帖子');
    await page.screenshot({ path: path.join(OUTPUT_DIR, 'error.png'), fullPage: false });
    await browser.close();
    process.exit(1);
  }

  console.log('\n正在保存帖子与下载图片...');
  const { savedCount, imgCount, postsDir } = await savePosts(allPosts);

  // 截图
  const screenshotPath = path.join(OUTPUT_DIR, 'screenshot.png');
  await page.screenshot({ path: screenshotPath, fullPage: false });

  // 汇总页面
  const stats = {
    total: allPosts.length,
    images: imgCount,
    time: new Date().toLocaleString(),
  };
  generateSummary(allPosts, stats);

  console.log(`\n┌─────────────────────────────────────┐`);
  console.log(`│ ✅  E2E 完成！                      │`);
  console.log(`│                                    │`);
  console.log(`│  帖子: ${String(savedCount).padStart(3)} 篇 → ${path.relative(process.cwd(), postsDir)}`);
  console.log(`│  图片: ${String(imgCount).padStart(3)} 张 → ${path.relative(process.cwd(), IMG_DIR)}`);
  console.log(`│  汇总: ${path.relative(process.cwd(), path.join(OUTPUT_DIR, 'index.html'))}`);
  console.log(`└─────────────────────────────────────┘`);

  await browser.close();
}

main().catch(err => {
  console.error('\nE2E 失败:', err);
  process.exit(1);
});
