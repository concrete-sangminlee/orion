/**
 * Every prompt the CLI shows must use a type the installed inquirer
 * registers. inquirer 14 dropped `list` (it is `select` now): `orion config`
 * and ten other commands failed at their first question, and nothing else in
 * the suite noticed because no test answers prompts.
 */
import fs from 'node:fs';
import path from 'node:path';
import inquirer from 'inquirer';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const CLI_DIR = path.resolve(__dirname, '..');

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(full);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts') ? [full] : [];
  });
}

/** The `type` of each question object passed to `inquirer.prompt(...)`, with its location. */
function promptTypes(file: string): { type: string; where: string }[] {
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf-8'), ts.ScriptTarget.Latest, true);
  const found: { type: string; where: string }[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'prompt' &&
      node.expression.expression.getText(source) === 'inquirer'
    ) {
      const questions = node.arguments[0];
      const objects = questions && ts.isArrayLiteralExpression(questions) ? questions.elements : questions ? [questions] : [];
      for (const question of objects) {
        if (!ts.isObjectLiteralExpression(question)) continue;
        for (const prop of question.properties) {
          if (ts.isPropertyAssignment(prop) && prop.name.getText(source) === 'type' && ts.isStringLiteral(prop.initializer)) {
            const { line } = source.getLineAndCharacterOfPosition(prop.getStart(source));
            found.push({ type: prop.initializer.text, where: `${path.relative(CLI_DIR, file)}:${line + 1}` });
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe('inquirer prompt types', () => {
  const registered = Object.keys((inquirer.prompt as unknown as { prompts: Record<string, unknown> }).prompts);
  const used = sourceFiles(CLI_DIR).flatMap(promptTypes);

  it('finds the prompts (the scan itself works)', () => {
    expect(registered).toContain('select');
    expect(used.length).toBeGreaterThan(40);
  });

  it('uses only types the installed inquirer registers', () => {
    const unknown = used.filter(({ type }) => !registered.includes(type)).map(({ type, where }) => `${where} type '${type}'`);
    expect(unknown).toEqual([]);
  });
});
