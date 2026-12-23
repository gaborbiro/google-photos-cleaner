import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FIREFOX_ID, FIREFOX_MIN_VERSION, FIREFOX_NAME, firefoxManifest } from '../scripts/firefoxManifest.mjs';
import { builtManifest } from '../scripts/localBuild.mjs';

const extension = resolve(import.meta.dirname, '..');
const chrome = JSON.parse(readFileSync(join(extension, 'static-app', 'manifest.json'), 'utf8'));

describe('the Firefox build\'s manifest', () => {
  const firefox = firefoxManifest(chrome) as typeof chrome;

  it('runs the same background code as an event page, as Firefox has no extension service workers', () => {
    expect(firefox.background).toEqual({ scripts: [chrome.background.service_worker], type: chrome.background.type });
  });

  it('asks for Chrome\'s permissions except those Firefox lacks (offscreen documents, keeping the computer awake), and the same sites', () => {
    expect(chrome.permissions).toEqual(expect.arrayContaining(['offscreen', 'power']));
    expect(firefox.permissions).toEqual(chrome.permissions.filter((p: string) => p !== 'offscreen' && p !== 'power'));
    expect(firefox.host_permissions).toEqual(chrome.host_permissions);
  });

  it('keeps the pages, scripts in Google Photos, version and security policy as they are', () => {
    for (const key of ['version', 'icons', 'action', 'content_scripts', 'content_security_policy']) expect(firefox[key]).toEqual(chrome[key]);
  });

  it('has a name within the 45 characters addons.mozilla.org allows, also as a local build', () => {
    expect(firefox.name).toBe(FIREFOX_NAME);
    expect((firefoxManifest(builtManifest(chrome, false)) as typeof chrome).name.length).toBeLessThanOrEqual(45);
  });

  it('has no Chrome-only keys, and Firefox\'s add-on id, oldest version and declared data instead', () => {
    for (const key of ['key', 'minimum_chrome_version', 'version_name']) expect(firefox).not.toHaveProperty(key);
    expect(firefox.browser_specific_settings).toEqual({
      gecko: { id: FIREFOX_ID, strict_min_version: FIREFOX_MIN_VERSION, data_collection_permissions: { required: ['none'], optional: ['technicalAndInteraction'] } },
    });
    // WebGPU (Windows) since 141; data_collection_permissions since 142; the page script in Google Photos' own page
    // ("world": "MAIN") since 128.
    expect(Number.parseFloat(FIREFOX_MIN_VERSION)).toBeGreaterThanOrEqual(142);
  });

  it('marks a local build as Chrome\'s does, except the version beside it, which Firefox does not show', () => {
    const local = firefoxManifest(builtManifest(chrome, false, 'firefox-spike')) as typeof chrome;
    expect(local.name).toBe(`${FIREFOX_NAME} (local build)`);
    expect(local.action.default_title).toBe('Photo Cleaner (local build: firefox-spike)');
    expect(local).not.toHaveProperty('version_name');
  });
});
