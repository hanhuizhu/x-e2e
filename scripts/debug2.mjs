// @ts-check
/** 深入检查 X user 数据结构 */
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

function findTweets(obj) {
  const result = [];
  function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (node.__typename === 'Tweet' && node.rest_id) { result.push(node); return; }
    for (const v of Object.values(node)) {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') walk(v);
    }
  }
  walk(obj);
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

  // 使用 waitForResponse 等待 HomeTimeline
  const timelinePromise = page.waitForResponse(
    resp => resp.url().includes('/i/api/graphql/') && resp.url().includes('HomeTimeline'),
    { timeout: 30000 }
  );

  console.log('Navigating to x.com/home...');
  await page.goto('https://x.com/home', { waitUntil: 'domcontentloaded', timeout: 60000 });

  console.log('Waiting for HomeTimeline API response...');
  const timelineResp = await timelinePromise;
  const json = await timelineResp.json();
  console.log(`Response received: ${(JSON.stringify(json).length / 1024).toFixed(1)}KB`);

  const tweets = findTweets(json);
  console.log(`Found ${tweets.length} tweets\n`);

  if (tweets.length === 0) {
    console.log('No tweets found in response');
    console.log('Response structure:', JSON.stringify(json).slice(0, 3000));
    await page.waitForTimeout(5000);
    await browser.close();
    return;
  }

  // Analyze first tweet's user data in detail
  const tweet = tweets[0];
  console.log('=== Tweet #1 user data analysis ===\n');

  // Full user result dump
  const userRes = tweet.core?.user_results?.result;
  if (!userRes) {
    console.log('No user_results.result!');
    console.log('tweet.core:', JSON.stringify(tweet.core).slice(0, 1000));
    await page.waitForTimeout(5000);
    await browser.close();
    return;
  }

  console.log('user result __typename:', userRes.__typename);
  console.log('user result keys:', Object.keys(userRes));

  // Dump ALL string fields on user result
  console.log('\n--- All user result top-level values ---');
  for (const [k, v] of Object.entries(userRes)) {
    if (v === null) console.log(`  ${k}: null`);
    else if (typeof v === 'string') console.log(`  ${k}: "${v.slice(0, 200)}"`);
    else if (typeof v === 'number' || typeof v === 'boolean') console.log(`  ${k}: ${v}`);
    else if (Array.isArray(v)) console.log(`  ${k}: Array(${v.length})`);
    else if (typeof v === 'object') {
      const subKeys = Object.keys(v);
      console.log(`  ${k}: {${subKeys.join(', ')}}`);
    } else console.log(`  ${k}: ${typeof v}`);
  }

  // Deep dump legacy
  if (userRes.legacy) {
    console.log('\n--- userRes.legacy full dump ---');
    console.log(JSON.stringify(userRes.legacy, null, 2).slice(0, 3000));
  }

  // Check if there's another structure
  if (userRes.core) {
    console.log('\n--- userRes.core ---');
    console.log(JSON.stringify(userRes.core).slice(0, 1000));
  }

  console.log('\n✅ Done');
  await page.waitForTimeout(5000);
  await browser.close();
}

main().catch(err => { console.error(err); process.exit(1); });
