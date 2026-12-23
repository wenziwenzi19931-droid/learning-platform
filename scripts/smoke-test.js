const http = require('http');

const base = process.env.SMOKE_BASE_URL || ('http://127.0.0.1:' + (process.env.PORT || '3001'));

function request(path) {
  return new Promise((resolve, reject) => {
    const req = http.get(base + path, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.setTimeout(10000, () => {
      req.destroy(new Error('Request timed out: ' + path));
    });
  });
}

async function main() {
  const health = await request('/api/health');
  if (health.status !== 200) throw new Error('/api/health returned ' + health.status);
  const parsed = JSON.parse(health.body);
  if (!parsed.ok) throw new Error('/api/health did not return ok=true');

  const home = await request('/');
  if (home.status !== 200) throw new Error('/ returned ' + home.status);
  if (!/梓晨学习平台|ZICHEN ACADEMY|login|登录/i.test(home.body)) {
    throw new Error('Home page did not look like the LMS shell');
  }

  console.log('Smoke test passed:', base);
}

main().catch(err => {
  console.error('Smoke test failed:', err.message);
  process.exit(1);
});
