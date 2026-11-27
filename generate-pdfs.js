const puppeteer = require('puppeteer');
const fs = require('fs');
const path = require('path');

const repoName = process.env.REPO_NAME || '';
const url = `http://localhost:8080/${repoName}/`;
const publicDir = path.join(__dirname, 'public');

const MARGIN_IN = 0.4;
// How full the page should be (1 = edge to edge). Slightly under 1 leaves a
// safety buffer so the last line never spills onto a second page.
const FILL = 0.985;

const formats = [
  { file: 'public/resume.a4.pdf', format: 'A4', widthIn: 8.27, heightIn: 11.69 },
  { file: 'public/resume.letter.pdf', format: 'Letter', widthIn: 8.5, heightIn: 11 }
];

const mimeFor = (ext) => {
  switch (ext.toLowerCase()) {
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.png':
      return 'image/png';
    case '.gif':
      return 'image/gif';
    case '.svg':
      return 'image/svg+xml';
    case '.webp':
      return 'image/webp';
    default:
      return 'application/octet-stream';
  }
};

// The layout is always rendered at a fixed desktop width (two columns), and
// the text size is grown until the content fills the page, so the text gets
// as large as the page allows instead of shrinking to fit.
const LAYOUT_W = 1200;
const MIN_FONT = 6;
const MAX_FONT = 40;

async function fitFontSize(page, f) {
  const printableW = (f.widthIn - 2 * MARGIN_IN) * 96;
  const printableH = (f.heightIn - 2 * MARGIN_IN) * 96;
  const scale = printableW / LAYOUT_W;

  await page.setViewport({ width: LAYOUT_W, height: 200 });

  const setSize = (px) =>
    page.evaluate((v) => {
      document.documentElement.style.fontSize = v + 'px';
    }, px);

  const fits = async (px) => {
    await setSize(px);
    const h = await page.evaluate(() => document.documentElement.scrollHeight);
    return h * scale <= printableH * FILL;
  };

  let lo = MIN_FONT; // fits
  let hi = MAX_FONT; // assumed too big

  if (await fits(hi)) {
    return { scale, px: hi };
  }

  while (hi - lo > 0.05) {
    const mid = (lo + hi) / 2;
    if (await fits(mid)) lo = mid;
    else hi = mid;
  }

  await setSize(lo);
  return { scale, px: lo };
}

(async () => {
  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 1600 });
  await page.emulateMediaType('screen');

  await page.goto(url, { waitUntil: 'networkidle0' });

  await page.addStyleTag({
    content: `
      .container, .container-lg, .container-xl, .container-xxl {
        max-width: 100% !important;
        padding-left: 0 !important;
        padding-right: 0 !important;
      }
      /* Trim the on-screen card chrome so the space goes to the text instead */
      .resume-wrapper {
        margin-top: 0 !important;
        margin-bottom: 0 !important;
        padding: 1.25rem !important;
        box-shadow: none !important;
        border: none !important;
      }
      /* No download links inside the downloadable files */
      .pdf-cta {
        display: none !important;
      }
      /* Keep the theme credit, but make it small and tight so it costs little space */
      .footer {
        padding-top: 0.5rem !important;
        padding-bottom: 0 !important;
      }
      .footer small.copyright {
        font-size: 0.7rem !important;
        line-height: 1.2 !important;
      }
      /* Hide the bare "year (c)" line under the credit (the credit itself stays) */
      .footer small.copyright:last-of-type {
        display: none !important;
      }
      /* Photo scales with the text */
      .resume-profile-image {
        max-width: 7.5rem !important;
      }
      /* Summary under the photo */
      .resume-intro {
        font-size: 1.1rem !important;
      }
      .resume-contact {
        font-size: 1rem !important;
      }
      /* Main column (work experience, projects, information) gets the most size */
      .resume-main .item-title {
        font-size: 1.2rem !important;
      }
      .resume-main .item-meta {
        font-size: 0.9rem !important;
      }
      .resume-main .item-content {
        font-size: 1.02rem !important;
      }
      /* Side column (education, skills, languages, interests) */
      .resume-aside .item,
      .resume-education-list,
      .resume-awards-list,
      .resume-lang-list,
      .resume-interests-list {
        font-size: 1rem !important;
      }
      .resume-aside .item-title {
        font-size: 1.15rem !important;
      }
      .resume-degree-time-org,
      .resume-degree-time {
        font-size: 0.85rem !important;
      }
    `
  });

  // Remove the dark mode toggle entirely before printing
  await page.evaluate(() => {
    document.querySelectorAll('.dark-mode-switch').forEach((el) => el.remove());
  });

  // Inline images from disk so they always appear in the PDF
  const imgSrcs = await page.$$eval('img', (imgs) =>
    imgs.map((img) => img.getAttribute('src'))
  );

  for (const src of imgSrcs) {
    if (!src) continue;

    let relPath = src;
    const prefix = `/${repoName}/`;
    if (repoName && relPath.startsWith(prefix)) {
      relPath = relPath.slice(prefix.length);
    } else if (relPath.startsWith('/')) {
      relPath = relPath.slice(1);
    }

    const filePath = path.join(publicDir, relPath);

    if (fs.existsSync(filePath)) {
      const data = fs.readFileSync(filePath);
      const mime = mimeFor(path.extname(filePath));
      const dataUri = `data:${mime};base64,${data.toString('base64')}`;

      await page.evaluate(
        (oldSrc, newSrc) => {
          document.querySelectorAll('img').forEach((img) => {
            if (img.getAttribute('src') === oldSrc) {
              img.src = newSrc;
            }
          });
        },
        src,
        dataUri
      );
      console.log('Inlined image from disk:', filePath);
    } else {
      console.error('Image file NOT found on disk at expected path:', filePath);
    }
  }

  await new Promise((resolve) => setTimeout(resolve, 500));

  for (const f of formats) {
    const { scale, px } = await fitFontSize(page, f);
    console.log(`${f.format}: font ${px.toFixed(2)}px, scale ${scale.toFixed(3)}`);

    await page.pdf({
      path: f.file,
      format: f.format,
      printBackground: true,
      scale,
      pageRanges: '1',
      margin: {
        top: `${MARGIN_IN}in`,
        bottom: `${MARGIN_IN}in`,
        left: `${MARGIN_IN}in`,
        right: `${MARGIN_IN}in`
      }
    });
  }

  await browser.close();
  console.log('PDFs generated successfully');
})();
