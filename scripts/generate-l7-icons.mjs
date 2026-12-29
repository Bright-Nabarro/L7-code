#!/usr/bin/env node

import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import sharp from "sharp";
import { encodePngIco, WINDOWS_ICON_SIZES } from "./lib/icon-export.ts";

const REPO_ROOT = NodePath.resolve(import.meta.dirname, "..");

export const L7_WORDMARK_PATH =
  "M21 36H34V80.5H59V92H21V36ZM63 36H107V46L85.5 92H71.3L92.1 47.5H63V36Z";

const APP_ICON_SVG = `<svg width="128" height="128" viewBox="0 0 128 128" fill="none" xmlns="http://www.w3.org/2000/svg">
<rect x="4" y="4" width="120" height="120" rx="26" fill="#FFFFFF" stroke="#0B0B0D" stroke-width="8"/>
<path d="${L7_WORDMARK_PATH}" fill="#0B0B0D"/>
</svg>
`;

const TEXT_LAYER_SVG = `<svg width="128" height="128" viewBox="0 0 128 128" fill="none" xmlns="http://www.w3.org/2000/svg">
<path d="${L7_WORDMARK_PATH}" fill="#0B0B0D"/>
</svg>
`;

const WIDGET_MARK_SVG = `<svg width="86" height="56" viewBox="21 36 86 56" fill="none" xmlns="http://www.w3.org/2000/svg">
<path d="${L7_WORDMARK_PATH}" fill="black"/>
</svg>
`;

// Android adaptive foreground: center the framed L7 mark inside the 72dp safe area (288px of 432px).
const ANDROID_ADAPTIVE_FOREGROUND_SVG = `<svg width="432" height="432" viewBox="0 0 432 432" fill="none" xmlns="http://www.w3.org/2000/svg">
<g transform="translate(88 88) scale(2)">
  <rect x="4" y="4" width="120" height="120" rx="26" fill="#FFFFFF" stroke="#0B0B0D" stroke-width="8"/>
  <path d="${L7_WORDMARK_PATH}" fill="#0B0B0D"/>
</g>
</svg>
`;

// Monochrome / themed icon & notification icon: pure white L7 wordmark on transparent background.
const ANDROID_MONOCHROME_SVG = `<svg width="432" height="432" viewBox="0 0 432 432" fill="none" xmlns="http://www.w3.org/2000/svg">
<g transform="translate(72 72) scale(2.25)">
  <path d="${L7_WORDMARK_PATH}" fill="#FFFFFF"/>
</g>
</svg>
`;

const ANDROID_NOTIFICATION_SVG = `<svg width="96" height="96" viewBox="0 0 96 96" fill="none" xmlns="http://www.w3.org/2000/svg">
<g transform="translate(10 10) scale(0.59375)">
  <path d="${L7_WORDMARK_PATH}" fill="#FFFFFF"/>
</g>
</svg>
`;

// macOS icon with standard ~824/1024 canvas padding so it aligns with macOS Dock icons.
const MACOS_ICON_SVG = `<svg width="1024" height="1024" viewBox="0 0 1024 1024" fill="none" xmlns="http://www.w3.org/2000/svg">
<g transform="translate(100 100) scale(6.4375)">
  <rect x="4" y="4" width="120" height="120" rx="26" fill="#FFFFFF" stroke="#0B0B0D" stroke-width="8"/>
  <path d="${L7_WORDMARK_PATH}" fill="#0B0B0D"/>
</g>
</svg>
`;

async function renderSvgToPng(svg, size) {
  const sizedSvg = svg
    .replace(/width="[^"]+"/, `width="${size}"`)
    .replace(/height="[^"]+"/, `height="${size}"`);
  return sharp(Buffer.from(sizedSvg), { density: 72 })
    .resize(size, size, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

async function writeFileRel(relPath, content) {
  const fullPath = NodePath.join(REPO_ROOT, relPath);
  await NodeFSP.mkdir(NodePath.dirname(fullPath), { recursive: true });
  await NodeFSP.writeFile(fullPath, content);
  console.log(`wrote ${relPath}`);
}

async function main() {
  // Vector sources
  await writeFileRel("assets/prod/logo.svg", APP_ICON_SVG);
  await writeFileRel("assets/prod/app-icon.icon/Assets/text.svg", TEXT_LAYER_SVG);
  await writeFileRel("apps/docs/public/logo.svg", APP_ICON_SVG);
  await writeFileRel("apps/mobile/assets/widget/T3Mark.svg", WIDGET_MARK_SVG);

  // 1024px platform icons
  const icon1024 = await renderSvgToPng(APP_ICON_SVG, 1024);
  const macos1024 = await renderSvgToPng(MACOS_ICON_SVG, 1024);
  await writeFileRel("assets/prod/black-ios-1024.png", icon1024);
  await writeFileRel("assets/prod/black-universal-1024.png", icon1024);
  await writeFileRel("assets/prod/black-macos-1024.png", macos1024);

  // Web PNGs
  const webSizes = [
    [16, "assets/prod/t3-black-web-favicon-16x16.png", "apps/web/public/favicon-16x16.png"],
    [32, "assets/prod/t3-black-web-favicon-32x32.png", "apps/web/public/favicon-32x32.png"],
    [180, "assets/prod/t3-black-web-apple-touch-180.png", "apps/web/public/apple-touch-icon.png"],
    [192, "assets/prod/t3-black-web-icon-192x192.png", "apps/web/public/icon-192x192.png"],
    [512, "assets/prod/t3-black-web-icon-512x512.png", "apps/web/public/icon-512x512.png"],
  ];
  const renderedBySize = new Map();
  for (const [size, prodRel, webRel] of webSizes) {
    const png = await renderSvgToPng(APP_ICON_SVG, size);
    renderedBySize.set(size, png);
    await writeFileRel(prodRel, png);
    await writeFileRel(webRel, png);
  }

  // Windows ICO (16..256)
  const windowsFrames = [];
  for (const size of WINDOWS_ICON_SIZES) {
    const contents = renderedBySize.get(size) ?? (await renderSvgToPng(APP_ICON_SVG, size));
    renderedBySize.set(size, contents);
    windowsFrames.push({ size, contents });
  }
  const windowsIco = encodePngIco(windowsFrames);
  await writeFileRel("assets/prod/t3-black-windows.ico", windowsIco);

  // Web favicon ICO (16, 32, 48)
  const faviconIco = encodePngIco(
    [16, 32, 48].map((size) => ({ size, contents: renderedBySize.get(size) })),
  );
  await writeFileRel("assets/prod/t3-black-web-favicon.ico", faviconIco);
  await writeFileRel("apps/web/public/favicon.ico", faviconIco);

  // Android mobile icons
  const androidForeground = await renderSvgToPng(ANDROID_ADAPTIVE_FOREGROUND_SVG, 432);
  const androidMonochrome = await renderSvgToPng(ANDROID_MONOCHROME_SVG, 432);
  const androidNotification = await renderSvgToPng(ANDROID_NOTIFICATION_SVG, 96);
  await writeFileRel("apps/mobile/assets/android-icon-foreground.png", androidForeground);
  await writeFileRel("apps/mobile/assets/android-icon-mark.png", androidMonochrome);
  await writeFileRel("apps/mobile/assets/android-notification-icon.png", androidNotification);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
