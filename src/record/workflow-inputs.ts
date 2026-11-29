import ts from "typescript";

/** Literal reads of the SDK input fixture must have a corresponding library input.
 * Resolve the signature so renamed fixtures work and unrelated input helpers are left alone. */
export function undeclaredWorkflowInputs(file: ts.SourceFile, checker: ts.TypeChecker, fixtures: ts.SourceFile | undefined, names: readonly string[] = []): string[] {
  const problems: string[] = [];
  function inspect(node: ts.Node): void {
    if (ts.isCallExpression(node)) {
      const key = node.arguments[0];
      if (key && ts.isStringLiteralLike(key) && !names.includes(key.text)) {
        const method = checker.getResolvedSignature(node)?.declaration;
        if (method && method.getSourceFile() === fixtures && ts.isMethodSignature(method) && ts.isIdentifier(method.name) && method.name.text === "input") {
          const { line, character } = file.getLineAndCharacterOfPosition(key.getStart(file));
          problems.push(`line ${line + 1}:${character + 1}: Declare ${JSON.stringify(key.text)} in workflow.inputs with a description, or use the name of a declared input.`);
        }
      }
    }
    ts.forEachChild(node, inspect);
  }
  inspect(file);
  return problems;
}
