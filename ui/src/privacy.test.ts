// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

// The folder of this file: ui/src.
const srcDir = fileURLToPath(new URL('./', import.meta.url));

// Browser APIs that reach the network (NFR-2). The extension talks to Docker only through the SDK.
const NETWORK_APIS = new Set(['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'sendBeacon']);

const SOURCE_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const TEST_FILE = /\.test\.[jt]sx?$/;

/**
 * The source files under src/ that the app is built from, relative to src/ with "/" separators:
 * test files and src/test/ (setup, helpers and fixtures for the tests) are left out.
 */
function appSourceFiles(): string[] {
  return readdirSync(srcDir, { recursive: true, encoding: 'utf8' })
    .map((path) => path.split('\\').join('/'))
    .filter((path) => SOURCE_FILE.test(path) && !TEST_FILE.test(path) && !path.startsWith('test/'))
    .sort();
}

function scriptKind(path: string): ts.ScriptKind {
  if (path.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (path.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (/\.[cm]?js$/.test(path)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

/**
 * Each use of a network API in a file, as "path:line name". The file is parsed, so comments don't
 * count; a name counts as an identifier (`fetch(…)`, `window.fetch`, `navigator.sendBeacon`) or as a
 * string of exactly that name (`globalThis['fetch']`).
 */
function networkApiUses(path: string): string[] {
  const text = readFileSync(join(srcDir, path), 'utf8');
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, scriptKind(path));
  const uses: string[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && NETWORK_APIS.has(node.text)) {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
      uses.push(`${path}:${line + 1} ${node.text}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return uses;
}

describe('privacy', () => {
  it('[NFR-2] no file under src/ (tests excluded) uses fetch, XMLHttpRequest, WebSocket, EventSource or navigator.sendBeacon', () => {
    const files = appSourceFiles();
    // The scan must see the app's code and nothing of the tests.
    expect(files).toEqual(expect.arrayContaining(['App.tsx', 'main.tsx', 'domain/types.ts']));
    expect(files.filter((path) => TEST_FILE.test(path) || path.startsWith('test/'))).toEqual([]);

    expect(files.flatMap(networkApiUses)).toEqual([]);
  });
});
