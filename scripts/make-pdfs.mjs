// Renders the downloadable PDFs from the build-only /print/ pages with Chromium, so they use
// the website's own fonts, colours and photos. Outputs are committed to public/downloads/.
// Run after data or copy changes: npm run pdfs
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const out = path.join(root, 'public', 'downloads');
const port = 4391;
fs.mkdirSync(out, { recursive: true });
const server = spawn(process.execPath, [path.join(root, 'scripts/serve.mjs')], { env: { ...process.env, PORT: String(port) }, stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 800));

const docs = [
  { url: '/print/profile/', file: 'nazir-company-profile.pdf', title: 'Company Profile', fixed: true },
  { url: '/print/capability/', file: 'nazir-capability-statement.pdf', title: 'Capability Statement', fixed: true },
  { url: '/print/project-list/', file: 'nazir-project-list.pdf', title: 'Project List', fixed: false },
];
// CHROMIUM_PATH: use a preinstalled Chromium when Playwright's own download is absent
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
let failed = false;
try {
  for (const d of docs) {
    const page = await browser.newPage({ viewport: { width: 794, height: 1123 } });
    await page.emulateMedia({ media: 'print' });
    await page.goto(`http://localhost:${port}${d.url}`, { waitUntil: 'networkidle' });
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all([...document.images].map((i) => (i.complete ? null : new Promise((r) => (i.onload = i.onerror = r)))));
    });
    // Bake each shaded photo (image plus its gradient) into one flat image. Chrome writes the
    // see-through gradient as a soft mask, which Apple Preview and iOS render with a pink cast.
    await page.evaluate(async () => {
      for (const box of document.querySelectorAll('.shade')) {
        const img = box.querySelector('img');
        if (!img || !img.naturalWidth) continue;
        const r = box.getBoundingClientRect();
        const k = 3;
        const c = document.createElement('canvas');
        c.width = Math.round(r.width * k);
        c.height = Math.round(r.height * k);
        const g = c.getContext('2d');
        // object-fit: cover, honouring the image's object-position
        const [px, py] = getComputedStyle(img).objectPosition.split(' ').map((v) => parseFloat(v) / 100);
        const s = Math.max(c.width / img.naturalWidth, c.height / img.naturalHeight);
        const w = img.naturalWidth * s, h = img.naturalHeight * s;
        g.drawImage(img, (c.width - w) * (isNaN(px) ? 0.5 : px), (c.height - h) * (isNaN(py) ? 0.5 : py), w, h);
        const grad = g.createLinearGradient(0, c.height, 0, 0);
        grad.addColorStop(0, 'rgba(8,16,28,0.9)');
        grad.addColorStop(0.55, 'rgba(8,16,28,0.45)');
        grad.addColorStop(1, 'rgba(8,16,28,0.15)');
        g.fillStyle = grad;
        g.fillRect(0, 0, c.width, c.height);
        const flat = new Image();
        flat.src = c.toDataURL('image/jpeg', 0.86);
        await flat.decode();
        flat.style.cssText = 'width:100%;height:100%;display:block;object-fit:fill';
        img.replaceWith(flat);
        box.classList.remove('shade');
      }
      // transparent logos: flatten onto white (and to greyscale) for the same reason
      for (const img of document.querySelectorAll('.logos img')) {
        if (!img.naturalWidth) continue;
        const c = document.createElement('canvas');
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const g = c.getContext('2d');
        g.fillStyle = '#fff';
        g.fillRect(0, 0, c.width, c.height);
        g.filter = 'grayscale(1)';
        g.drawImage(img, 0, 0);
        const w = img.getBoundingClientRect().width;
        img.src = c.toDataURL('image/jpeg', 0.92);
        await img.decode();
        img.style.filter = 'none';
        img.style.width = `${w}px`;
      }
    });
    if (d.fixed) {
      // every fixed A4 page must hold its content
      const over = await page.evaluate(() =>
        [...document.querySelectorAll('.page')].flatMap((pg, i) => {
          const box = pg.getBoundingClientRect();
          const foot = pg.querySelector('.pfoot')?.getBoundingClientRect();
          const limit = foot ? foot.top - 2 : box.bottom;
          const bad = [...pg.querySelectorAll('.pad *, .on-photo *, .cs-pad *')].filter((el) => {
            const r = el.getBoundingClientRect();
            return r.height > 0 && r.bottom > limit + 0.5;
          });
          return bad.length ? [`page ${i + 1}: ${bad.length} elements run past the page (${bad[0].tagName}.${bad[0].className})`] : [];
        }),
      );
      if (over.length) {
        failed = true;
        console.error(`${d.file}:\n  ${over.join('\n  ')}`);
      }
    }
    await page.pdf({
      path: path.join(out, d.file),
      format: 'A4',
      printBackground: true,
      preferCSSPageSize: true,
      displayHeaderFooter: !d.fixed,
      headerTemplate: '<span></span>',
      footerTemplate: d.fixed
        ? '<span></span>'
        : `<div style="width:100%;margin:0 16mm;display:flex;justify-content:space-between;font-family:Arial,sans-serif;font-size:7px;letter-spacing:.04em;color:#5f6b77;border-top:0.5px solid #e3e6ea;padding-top:6px"><span>Nazir and Company (Pvt) Ltd  ·  ${d.title}</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`,
    });
    await page.close();
    console.log(`${d.file}: ${Math.round(fs.statSync(path.join(out, d.file)).size / 1024)} KB`);
  }
} finally {
  await browser.close();
  server.kill();
}
if (failed) process.exit(1);
