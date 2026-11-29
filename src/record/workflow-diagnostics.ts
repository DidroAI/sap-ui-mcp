import type { Node, SourceFile, TypeChecker } from "typescript";
import { ts } from "./workflow-compiler.js";

/** Additional workflow checks that require the resolved SDK and TypeScript types. */
export function workflowDiagnostics(file: SourceFile, checker: TypeChecker, fixtures: SourceFile | undefined, inputNames: readonly string[] = [], outputNames: readonly string[] = []): string[] {
  const problems: string[] = [];
  function inspect(node: Node): void {
    if (ts.isExpressionStatement(node)) {
      let expr = node.expression;
      while (ts.isParenthesizedExpression(expr) || ts.isVoidExpression(expr)) expr = expr.expression;
      if (ts.isCallExpression(expr)) {
        const type = checker.getTypeAtLocation(expr);
        const awaited = checker.getAwaitedType(type);
        if (awaited && awaited !== type && type.getProperty("then")) {
          const { line, character } = file.getLineAndCharacterOfPosition(expr.getStart(file));
          problems.push(`line ${line + 1}:${character + 1}: Await or return this promise so the workflow waits for its result.`);
        }
      }
    }
    if (ts.isCallExpression(node)) {
      const key = node.arguments[0];
      if (key) {
        const method = checker.getResolvedSignature(node)?.declaration;
        if (method && method.getSourceFile() === fixtures && ts.isMethodSignature(method) && ts.isIdentifier(method.name) && (method.name.text === "input" || method.name.text === "output")) {
          const names = method.name.text === "input" ? inputNames : outputNames;
          const type = checker.getTypeAtLocation(key);
          const possible = type.isUnion() ? type.types : [type];
          for (const member of possible) {
            if (!member.isStringLiteral() || names.includes(member.value)) continue;
            const { line, character } = file.getLineAndCharacterOfPosition(key.getStart(file));
            problems.push(`line ${line + 1}:${character + 1}: Declare ${JSON.stringify(member.value)} in workflow.${method.name.text}s with a description, or use the name of a declared ${method.name.text}.`);
          }
        }
      }
    }
    ts.forEachChild(node, inspect);
  }
  inspect(file);
  return problems;
}
