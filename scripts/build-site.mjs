import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist");
const TEMP = path.join(ROOT, ".dist-build");
const HTML_FILES = [
  "index.html",
  "request-testing.html",
  "privacy.html",
  "concerned-about-a-material.html",
  "asbestos-testing-before-building-work.html",
  "help-after-asbestos-material-disturbed.html",
  "asbestos-testing-managed-properties.html"
];

const TEMPLATE_CITY = "Spokane";
const TEMPLATE_STATE = "Washington";
const TEMPLATE_DOMAIN = "beaumontasbestostesting.com";
const TEMPLATE_ANALYTICS_ID = "G-0C8ZHDXTMM";
const TEMPLATE_TURNSTILE_KEY = "0x4AAAAAAGd8sNasGJMUnfA3";

function fail(message) {
  console.error(`Build failed: ${message}`);
  process.exit(1);
}

async function validateGeneratedOutput() {
  const forbidden = [
    ["Beaumont reference", /beaumont/i],
    ["old Google Analytics ID", new RegExp(TEMPLATE_ANALYTICS_ID)],
    ["old Turnstile site key", new RegExp(TEMPLATE_TURNSTILE_KEY)]
  ];

  const textExtensions = new Set([
    ".html", ".css", ".js", ".json", ".txt", ".xml", ".svg"
  ]);

  async function inspect(directory) {
    const entries = await fs.readdir(directory, { withFileTypes: true });

    for (const entry of entries) {
      const fullPath = path.join(directory, entry.name);

      if (entry.isDirectory()) {
        await inspect(fullPath);
        continue;
      }

      if (!textExtensions.has(path.extname(entry.name).toLowerCase())) {
        continue;
      }

      const content = await fs.readFile(fullPath, "utf8");

      for (const [label, pattern] of forbidden) {
        if (pattern.test(content)) {
          fail(`Generated output contains ${label}: ${path.relative(DIST, fullPath)}`);
        }
      }
    }
  }

  await inspect(DIST);
}


function count(text, value) {
  return text.split(value).length - 1;
}

function validate(config, mode) {
  for (const field of ["siteName", "city", "state", "stateCode"]) {
    if (typeof config[field] !== "string" || !config[field].trim()) {
      fail(`site.config.json must contain a non-empty "${field}".`);
    }
  }

  if (typeof config.showPublicPhone !== "boolean") {
    fail('"showPublicPhone" must be true or false.');
  }

  if (config.showPublicPhone &&
      !/^\+[1-9]\d{7,14}$/.test(config.publicPhone || "")) {
    fail('"publicPhone" must be a valid international E.164 number when showPublicPhone is true.');
  }

  if (config.analyticsId &&
      !/^G-[A-Z0-9]+$/.test(config.analyticsId)) {
    fail('"analyticsId" must be a valid GA4 measurement ID.');
  }

  if (mode === "production") {
    if (!config.domain ||
        config.domain.includes("://") ||
        config.domain.includes("/") ||
        config.domain.includes(" ")) {
      fail('Production requires "domain" as a hostname without protocol or path.');
    }

    try {
      const parsed = new URL(`https://${config.domain}`);
      if (parsed.hostname !== config.domain || !config.domain.includes(".")) {
        fail('"domain" must be a valid hostname.');
      }
    } catch {
      fail('"domain" must be a valid hostname.');
    }

    if (!config.turnstileSiteKey?.trim()) {
      fail('Production requires "turnstileSiteKey".');
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(config.privacyEmail || "")) {
      fail('Production requires a valid "privacyEmail".');
    }
  }

  if (config.domain &&
      (config.domain.includes("://") ||
       config.domain.includes("/") ||
       config.domain.includes(" "))) {
    fail('"domain" must be a hostname without protocol or path.');
  }
}

function transformHtml(source, config, mode, filename) {
  let html = source;

  const expectedPhoneCtaMarkers = {
    "index.html": 2,
    "concerned-about-a-material.html": 2,
    "asbestos-testing-before-building-work.html": 2,
    "help-after-asbestos-material-disturbed.html": 2,
    "asbestos-testing-managed-properties.html": 2,
    "request-testing.html": 1
  };

  const requiredCounts = [
    [TEMPLATE_CITY, 1],
    ["BEAUMONT, TEXAS", 1],
    ["PUBLIC_PHONE_LINK", 1]
  ];

  const expectedPhoneCtaCount = expectedPhoneCtaMarkers[filename] || 0;
  if (count(html, "<!-- PUBLIC_PHONE_CTA -->") !== expectedPhoneCtaCount) {
    fail(`${filename} must contain exactly ${expectedPhoneCtaCount} public phone CTA markers.`);
  }

  for (const [value, minimum] of requiredCounts) {
    if (count(html, value) < minimum) {
      fail(`${filename} is missing expected template text: ${value}`);
    }
  }

  // Replace the complete brand name before replacing individual city names.
  html = html.replaceAll(
    `${TEMPLATE_CITY} Asbestos Testing`,
    config.siteName
  );

  html = html.replaceAll(
    `${TEMPLATE_CITY}, WA`,
    `${config.city}, ${config.stateCode}`
  );

  html = html.replaceAll(
    `${TEMPLATE_CITY}, ${TEMPLATE_STATE}`,
    `${config.city}, ${config.state}`
  );

  html = html.replaceAll(TEMPLATE_CITY, config.city);
  html = html.replaceAll(TEMPLATE_STATE, config.state);

  html = html.replaceAll(
    "ASBESTOS TESTING · BEAUMONT, TEXAS",
    `ASBESTOS TESTING · ${config.city.toUpperCase()}, ${config.state.toUpperCase()}`
  );
  html = html.replaceAll(
    "BEAUMONT, TEXAS",
    `${config.city.toUpperCase()}, ${config.state.toUpperCase()}`
  );

  // Public phone is optional and independent of the visitor's form phone field.
  const phoneLink = config.showPublicPhone
    ? `<a class="nav-phone" href="tel:${config.publicPhone}">Call ${config.publicPhone}</a>`
    : "";

  html = html.replace(
    "        <!-- PUBLIC_PHONE_LINK -->\n",
    phoneLink ? `        ${phoneLink}\n` : ""
  );

  const phoneCtaLink = config.showPublicPhone
    ? `<a class="button button-phone" href="tel:${config.publicPhone}">Call ${config.publicPhone}</a>`
    : "";

  html = html.replaceAll("<!-- PUBLIC_PHONE_CTA -->", phoneCtaLink);

  // Never leave the Beaumont canonical URL in generated output.
  const canonicalPattern = /^\s*<link rel="canonical" href="https:\/\/beaumontasbestostesting\.com\/[^"]*">\s*$/m;
  if (config.domain) {
    if (!canonicalPattern.test(html)) {
      fail(`${filename} is missing its expected canonical URL.`);
    }
    html = html.replace(
      /https:\/\/beaumontasbestostesting\.com/g,
      `https://${config.domain}`
    );
  } else {
    if (!canonicalPattern.test(html)) {
      fail(`${filename} is missing its expected canonical URL.`);
    }
    html = html.replace(canonicalPattern, "");
  }

  // Analytics is omitted from preview when no measurement ID is configured.
  const analyticsBlock =
    /\s*<!-- Google Analytics 4 -->\s*<script async src="https:\/\/www\.googletagmanager\.com\/gtag\/js\?id=G-[^"]+"><\/script>\s*<script>[\s\S]*?gtag\('config', 'G-[^']+'\);\s*<\/script>/;

  if (config.analyticsId) {
    html = html.replaceAll(TEMPLATE_ANALYTICS_ID, config.analyticsId);
  } else {
    if (!analyticsBlock.test(html)) {
      fail(`${filename} is missing its expected Google Analytics block.`);
    }
    html = html.replace(analyticsBlock, "");
  }

  // Do not carry Beaumont's Turnstile key into another site's preview.
  if (config.turnstileSiteKey) {
    html = html.replaceAll(TEMPLATE_TURNSTILE_KEY, config.turnstileSiteKey);
  } else if (filename === "request-testing.html") {
    const turnstileBlock =
      /            <div class="form-field turnstile-field">\s*<div class="cf-turnstile" data-sitekey="[^"]+"><\/div>\s*<span class="field-error" id="error-turnstile"><\/span>\s*<\/div>/;

    if (!turnstileBlock.test(html)) {
      fail("request-testing.html is missing its expected Turnstile widget.");
    }
    html = html.replace(turnstileBlock, "");
  }

  // The privacy contact email must never point to Beaumont.
  if (config.privacyEmail) {
    html = html.replace(
      /privacy@beaumontasbestostesting\.com/g,
      config.privacyEmail
    );
  } else if (filename === "privacy.html") {
    const emailParagraph =
      /        <p><strong>Email:<\/strong> <a href="mailto:privacy@beaumontasbestostesting\.com">privacy@beaumontasbestostesting\.com<\/a><\/p>\n/;

    if (!emailParagraph.test(html)) {
      fail("privacy.html is missing its expected privacy email paragraph.");
    }
    html = html.replace(emailParagraph, "");
  }

  return html;
}

async function main() {
  const modeArg = process.argv.find(arg => arg.startsWith("--mode="));
  const mode = modeArg?.split("=")[1] || "preview";

  if (!["preview", "production"].includes(mode)) {
    fail('Use "--mode=preview" or "--mode=production".');
  }

  let config;
  try {
    config = JSON.parse(
      await fs.readFile(path.join(ROOT, "site.config.json"), "utf8")
    );
  } catch (error) {
    fail(`Could not read site.config.json: ${error.message}`);
  }

  validate(config, mode);

  const outputFiles = [];

  for (const filename of HTML_FILES) {
    let source;
    try {
      source = await fs.readFile(path.join(ROOT, filename), "utf8");
    } catch {
      fail(`Missing source HTML file: ${filename}`);
    }

    const html = transformHtml(source, config, mode, filename);
    outputFiles.push([filename, html]);
  }

  // Prepare a fresh output directory without touching the source files.
  await fs.rm(TEMP, { recursive: true, force: true });
  await fs.mkdir(TEMP, { recursive: true });

  for (const [filename, html] of outputFiles) {
    await fs.writeFile(path.join(TEMP, filename), html);
  }

  for (const directory of ["assets", "functions"]) {
    try {
      await fs.cp(
        path.join(ROOT, directory),
        path.join(TEMP, directory),
        { recursive: true }
      );
    } catch {
      fail(`Could not copy required directory: ${directory}`);
    }
  }

  // Search-engine files are generated only when the real domain is known.
  if (config.domain) {
    for (const filename of ["robots.txt", "sitemap.xml"]) {
      let content = await fs.readFile(path.join(ROOT, filename), "utf8");
      content = content.replaceAll(
        `https://${TEMPLATE_DOMAIN}`,
        `https://${config.domain}`
      );
      await fs.writeFile(path.join(TEMP, filename), content);
    }
  }

  await fs.rm(DIST, { recursive: true, force: true });
  await fs.rename(TEMP, DIST);

  await validateGeneratedOutput();

  console.log(`Build completed in ${mode} mode.`);
  console.log(`Site: ${config.siteName}`);
  console.log(`Output: ${DIST}`);
  console.log(`Public phone: ${config.showPublicPhone ? "enabled" : "disabled"}`);
  console.log(`Domain files: ${config.domain ? "included" : "omitted until configured"}`);
}

main().catch(error => fail(error.message));
