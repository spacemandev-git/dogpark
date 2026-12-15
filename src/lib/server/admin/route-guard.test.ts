/**
 * Walks every file under src/routes/(platform)/admin and fails if a server `load`, a form action or
 * an endpoint handler does not call `requireSiteAdmin(...)` as its first statement. A layout's `load`
 * does not run for actions or endpoints, so each one must check for itself.
 *
 * It also refuses universal `+page.ts` / `+layout.ts` files there: their `load` runs in the
 * browser too, where no check can protect anything.
 */

import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';

const ROUTES = resolve(import.meta.dir, '../../../routes/(platform)/admin');
const HANDLER_NAMES = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD', 'fallback']);

function walk(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		return statSync(path).isDirectory() ? walk(path) : [path];
	});
}

type FunctionLike = ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction | ts.MethodDeclaration;

function asFunction(node: ts.Node | undefined): FunctionLike | null {
	if (!node) return null;
	if (ts.isSatisfiesExpression(node) || ts.isAsExpression(node) || ts.isParenthesizedExpression(node)) {
		return asFunction(node.expression);
	}
	if (ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) {
		return node;
	}
	return null;
}

function unwrapObject(node: ts.Node | undefined): ts.ObjectLiteralExpression | null {
	if (!node) return null;
	if (ts.isSatisfiesExpression(node) || ts.isAsExpression(node) || ts.isParenthesizedExpression(node)) {
		return unwrapObject(node.expression);
	}
	return ts.isObjectLiteralExpression(node) ? node : null;
}

/** True when the function's first statement calls `requireSiteAdmin(<its first parameter>)`. */
function guardsFirst(fn: FunctionLike): boolean {
	const body = fn.body;
	if (!body || !ts.isBlock(body)) return false;
	const first = body.statements[0];
	const param = fn.parameters[0]?.name;
	if (!first || !param || !ts.isIdentifier(param)) return false;
	let found = false;
	const visit = (node: ts.Node) => {
		if (
			ts.isCallExpression(node) &&
			ts.isIdentifier(node.expression) &&
			node.expression.text === 'requireSiteAdmin' &&
			node.arguments.length === 1 &&
			ts.isIdentifier(node.arguments[0]) &&
			node.arguments[0].text === param.text
		) {
			found = true;
		}
		ts.forEachChild(node, visit);
	};
	visit(first);
	return found;
}

interface Checked {
	file: string;
	name: string;
	guarded: boolean;
}

function checkFile(path: string): Checked[] {
	const file = relative(ROUTES, path);
	const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
	const out: Checked[] = [];
	const isServerModule = /\+(page|layout)\.server\.ts$/.test(path);
	const isEndpoint = /\+server\.ts$/.test(path);

	const imported = source.statements.some(
		(s) =>
			ts.isImportDeclaration(s) &&
			ts.isStringLiteral(s.moduleSpecifier) &&
			s.moduleSpecifier.text.endsWith('/server/guards.ts') &&
			s.getText().includes('requireSiteAdmin')
	);

	const consider = (name: string, node: ts.Node | undefined) => {
		if (isServerModule && name === 'load') {
			const fn = asFunction(node);
			out.push({ file, name: 'load', guarded: Boolean(fn && imported && guardsFirst(fn)) });
		} else if (isServerModule && name === 'actions') {
			const object = unwrapObject(node);
			if (!object) {
				out.push({ file, name: 'actions (not an object literal)', guarded: false });
				return;
			}
			for (const property of object.properties) {
				const label = `action ${property.name?.getText() ?? '?'}`;
				const fn = ts.isPropertyAssignment(property)
					? asFunction(property.initializer)
					: ts.isMethodDeclaration(property)
						? property
						: null;
				out.push({ file, name: label, guarded: Boolean(fn && imported && guardsFirst(fn)) });
			}
		} else if (isEndpoint && HANDLER_NAMES.has(name)) {
			const fn = asFunction(node);
			out.push({ file, name, guarded: Boolean(fn && imported && guardsFirst(fn)) });
		}
	};

	for (const statement of source.statements) {
		const exported = ts.getModifiers(statement as ts.HasModifiers)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
		if (ts.isFunctionDeclaration(statement) && exported && statement.name) {
			consider(statement.name.text, statement);
		} else if (ts.isVariableStatement(statement) && exported) {
			for (const declaration of statement.declarationList.declarations) {
				if (ts.isIdentifier(declaration.name)) consider(declaration.name.text, declaration.initializer);
			}
		} else if (ts.isExportDeclaration(statement)) {
			// `export { load }` would hide the function from this check, so it is not allowed here.
			out.push({ file, name: 'export { … } re-export', guarded: false });
		}
	}
	return out;
}

describe('every admin route checks requireSiteAdmin', () => {
	const files = walk(ROUTES);

	test('the admin routes exist', () => {
		expect(files.some((f) => f.endsWith('+layout.server.ts'))).toBe(true);
	});

	test('no universal load files', () => {
		const universal = files.filter((f) => /\+(page|layout)\.(ts|js)$/.test(f)).map((f) => relative(ROUTES, f));
		expect(universal).toEqual([]);
	});

	test('no JavaScript server files the check cannot read', () => {
		const js = files.filter((f) => /\+(page\.server|layout\.server|server)\.js$/.test(f)).map((f) => relative(ROUTES, f));
		expect(js).toEqual([]);
	});

	test('every page under /admin has a server load', () => {
		const pages = files.filter((f) => f.endsWith('+page.svelte'));
		const missing = pages.filter((page) => !files.includes(page.replace('+page.svelte', '+page.server.ts')));
		expect(missing.map((f) => relative(ROUTES, f))).toEqual([]);
	});

	const checked = files.filter((f) => /\+(page\.server|layout\.server|server)\.ts$/.test(f)).flatMap(checkFile);

	test('found the loads, actions and handlers to check', () => {
		expect(checked.length).toBeGreaterThan(0);
	});

	test('each one calls requireSiteAdmin(event) first', () => {
		const unguarded = checked.filter((c) => !c.guarded).map((c) => `${c.file}: ${c.name}`);
		expect(unguarded).toEqual([]);
	});
});
