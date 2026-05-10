// @ts-check
/** 快速检查 X GraphQL API 响应中帖子数据的实际结构 */
import { chromium } from 'playwright';
import { execSync } from 'child_process';
import { fileURLToPath } from 'url';
import path from 'path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function getCookies(domain = 'x.com') {
  const script = path.join(__dirname, 'extract_cookies.py');
  const raw = execSync(`python3 "${script}" "${domain}"`, { encoding: 'utf-8' });
  return JSON.parse(raw);
}

function toPlaywrightCookies(cookies) {
  const result = [];
  for (const [name, value] of Object.entries(cookies)) {
    for (const domain of ['.x.com', '.twitter.com']) {
      result.push({ name, value, domain, path: '/', httpOnly: false, secure: true, sameSite: 'Lax' });
    }
  }
  return result;
}

async function main() {
  const rawCookies = getCookies('x.com');
  if (rawCookies.error) { console.error(rawCookies.error); process.exit(1); }

  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  });
  await context.addCookies(toPlaywrightCookies(rawCookies));
  const page = await context.newPage();

  // 收集所有 GraphQL 响应，持续 8 秒
  const responses = [];
  page.on('response', async response => {
    const url = response.url();
    if (!url.includes('/i/api/graphql/')) return;
    try {
      const json = await response.json();
      responses.push({ url, json });
    } catch {}
  });

  await page.goto('https://x.com/home', { waitUntil: 'load', timeout: 90000 });
  await page.waitForSelector('[data-testid="primaryColumn"]', { timeout: 20000 });

  // 等待收集响应
  console.log('等待收集 API 响应...');
  await page.waitForTimeout(8000);

  console.log(`\n共捕获 ${responses.length} 个 GraphQL 响应\n`);

  // 打印每个响应的 URL 和大小概览
  for (let r = 0; r < responses.length; r++) {
    const { url } = responses[r];
    const name = url.split('/').pop() || url;
    const sizeEst = JSON.stringify(responses[r].json).length;
    const hasTweets = findTweets(responses[r].json).length > 0;
    console.log(`  [${r}] ${name}  (${(sizeEst / 1024).toFixed(1)}KB) ${hasTweets ? '📦 含推文' : ''}`);
  }

  // 找第一个有推文的响应
  const tweetResponse = responses.find(r => findTweets(r.json).length > 0);
  if (!tweetResponse) {
    console.log('\n❌ 所有响应均不含 Tweet 对象');
    console.log('尝试检查第一个响应的顶层结构...');
    if (responses.length > 0) {
      const first = responses[0].json;
      console.log('Top keys:', Object.keys(first));
      if (first.data) console.log('data keys:', Object.keys(first.data));
    }
    await page.waitForTimeout(30000);
    await browser.close();
    return;
  }

  console.log(`\n=== 分析第一个含推文的响应 ===`);
  console.log('URL:', tweetResponse.url);

  const tweets = findTweets(tweetResponse.json);
  console.log(`找到 ${tweets.length} 个 Tweet 对象\n`);

  for (let t = 0; t < Math.min(tweets.length, 3); t++) {
    const tweet = tweets[t];
    console.log(`--- Tweet #${t + 1} (rest_id: ${tweet.rest_id}) ---`);
    console.log('Top-level keys:', Object.keys(tweet));

    // 作者信息
    if (tweet.core) {
      console.log('core keys:', Object.keys(tweet.core));
      const userRes = tweet.core.user_results?.result;
      if (userRes) {
        console.log('user_results.result keys:', userRes ? Object.keys(userRes) : 'N/A');
        if (userRes?.legacy) {
          console.log('  screen_name:', userRes.legacy.screen_name);
          console.log('  name:', userRes.legacy.name);
        }
      }
    } else {
      console.log('⚠️ No core field!');
    }

    // 旧格式内容
    if (tweet.legacy) {
      console.log('legacy keys:', Object.keys(tweet.legacy));
      console.log('  full_text:', JSON.stringify(tweet.legacy.full_text).slice(0, 200));
      const media = tweet.legacy.extended_entities?.media || tweet.legacy.entities?.media || [];
      console.log('  media count:', media.length);
      if (media.length > 0) {
        console.log('  first media type:', media[0].type, 'url:', media[0].media_url_https || media[0].media_url);
      }
    } else {
      console.log('⚠️ No legacy field!');
    }

    // note_tweet（新格式长文本）
    if (tweet.note_tweet) {
      console.log('note_tweet exists');
      const nt = tweet.note_tweet.note_tweet_results?.result;
      if (nt) {
        console.log('  note_tweet text:', JSON.stringify(nt.text).slice(0, 200));
        if (nt.media) console.log('  note_tweet media:', JSON.stringify(nt.media).slice(0, 200));
        if (nt.entity_set) console.log('  note_tweet entity_set keys:', Object.keys(nt.entity_set));
      }
    }

    // 检查有无其他携带文本的字段
    for (const key of Object.keys(tweet)) {
      if (!['core', 'legacy', 'note_tweet', 'rest_id', '__typename', 'has_birdwatch_notes', 'quoted_status_result', 'card', 'unmention_data', 'edit_control', 'is_translatable', 'views', 'source', 'lang', 'reply_settings', 'ext', 'author_community_relationship'].includes(key)) {
        console.log(`  Other key: ${key} =`, typeof tweet[key]);
      }
    }

    console.log('');
  }

  console.log('✅ 分析完成。浏览器保持打开 30 秒...');
  await page.waitForTimeout(30000);
  await browser.close();
}

function findTweets(obj) {
  const result = [];
  function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (node.__typename === 'Tweet' && node.rest_id) {
      result.push(node);
      return;
    }
    for (const v of Object.values(node)) {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') walk(v);
    }
  }
  walk(obj);
  return result;
}

main().catch(err => { console.error(err); process.exit(1); });
