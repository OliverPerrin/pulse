// Assembles the static website. Its demo is the real dashboard from app/,
// running on sample data, so the site always matches the app.
import { cp, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const inProject = name => fileURLToPath(new URL(`../${name}`, import.meta.url));
const output = inProject('site-dist');
const demoPage = `${output}/demo/index.html`;

function insertBefore(html, marker, addition) {
  if (!html.includes(marker)) throw new Error(`app/index.html no longer contains ${marker}`);
  return html.replace(marker, `${addition}\n    ${marker}`);
}

await rm(output, { recursive: true, force: true });
await cp(inProject('marketing'), output, { recursive: true });
await cp(inProject('app'), `${output}/demo`, { recursive: true });

let page = await readFile(demoPage, 'utf8');
page = insertBefore(page, '<link rel="icon"', '<base href="/demo/" />\n    <meta name="robots" content="noindex" />');
page = insertBefore(page, '<script type="module" src="main.js">', '<script src="/sample-data.js"></script>');
await writeFile(demoPage, page);
console.log(`Pulse marketing site built at ${output}`);
