import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

export interface TranspileResult {
  ok: boolean;
  entryMjsPath: string;
  testEntryMjsPath?: string;
  allowedReadFiles?: string[];
  diagnosticError?: string;
}

const TS_EXTENSIONS = new Set([".ts", ".mts", ".tsx"]);
const JS_EXTENSIONS = new Set([".js", ".mjs", ".jsx"]);

function toMjsRelativePath(relPosixPath: string): string {
  return relPosixPath.replace(/\.(?:ts|mts|tsx)$/i, ".mjs");
}

function resolveRelativeImportSpecifier(
  currentRelFile: string,
  specifier: string,
  knownRelFiles: Set<string>
): string {
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) {
    return specifier;
  }

  const currentDir = path.posix.dirname(currentRelFile);
  const joined = path.posix.normalize(
    currentDir === "." ? specifier : path.posix.join(currentDir, specifier)
  );
  if (joined.startsWith("..") || path.posix.isAbsolute(joined)) {
    return specifier;
  }

  const base = joined.replace(/\.(?:ts|mts|tsx|js|mjs|jsx)$/i, "");
  let targetRelPath: string | null = null;

  for (const ext of [".ts", ".mts", ".tsx"]) {
    if (knownRelFiles.has(`${base}${ext}`)) {
      targetRelPath = `${base}.mjs`;
      break;
    }
  }

  if (!targetRelPath) {
    for (const ext of [".ts", ".mts", ".tsx"]) {
      if (knownRelFiles.has(`${base}/index${ext}`)) {
        targetRelPath = `${base}/index.mjs`;
        break;
      }
    }
  }

  if (!targetRelPath) {
    for (const ext of [".mjs", ".js"]) {
      if (knownRelFiles.has(`${base}${ext}`)) {
        targetRelPath = `${base}${ext}`;
        break;
      }
      if (knownRelFiles.has(`${base}/index${ext}`)) {
        targetRelPath = `${base}/index${ext}`;
        break;
      }
    }
  }

  if (!targetRelPath) {
    return specifier;
  }

  const relFromDir = path.posix.relative(
    currentDir === "." ? "" : currentDir,
    targetRelPath
  );
  return relFromDir.startsWith("./") || relFromDir.startsWith("../")
    ? relFromDir
    : `./${relFromDir}`;
}

function createRelativeImportTransformer(
  currentRelFile: string,
  knownRelFiles: Set<string>
): ts.TransformerFactory<ts.SourceFile> {
  return (context: ts.TransformationContext) => {
    const visit: ts.Visitor = (node: ts.Node): ts.Node => {
      if (
        ts.isImportDeclaration(node) &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier)
      ) {
        const rewritten = resolveRelativeImportSpecifier(
          currentRelFile,
          node.moduleSpecifier.text,
          knownRelFiles
        );
        if (rewritten !== node.moduleSpecifier.text) {
          return ts.factory.updateImportDeclaration(
            node,
            node.modifiers,
            node.importClause,
            ts.factory.createStringLiteral(rewritten),
            node.attributes
          );
        }
      } else if (
        ts.isExportDeclaration(node) &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier)
      ) {
        const rewritten = resolveRelativeImportSpecifier(
          currentRelFile,
          node.moduleSpecifier.text,
          knownRelFiles
        );
        if (rewritten !== node.moduleSpecifier.text) {
          return ts.factory.updateExportDeclaration(
            node,
            node.modifiers,
            node.isTypeOnly,
            node.exportClause,
            ts.factory.createStringLiteral(rewritten),
            node.attributes
          );
        }
      } else if (
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        node.arguments.length >= 1 &&
        node.arguments[0] &&
        ts.isStringLiteral(node.arguments[0])
      ) {
        const firstArg = node.arguments[0];
        const rewritten = resolveRelativeImportSpecifier(
          currentRelFile,
          firstArg.text,
          knownRelFiles
        );
        if (rewritten !== firstArg.text) {
          return ts.factory.updateCallExpression(
            node,
            node.expression,
            node.typeArguments,
            [ts.factory.createStringLiteral(rewritten), ...node.arguments.slice(1)]
          );
        }
      }

      return ts.visitEachChild(node, visit, context);
    };

    return (sourceFile: ts.SourceFile) => ts.visitNode(sourceFile, visit) as ts.SourceFile;
  };
}

function formatTsDiagnostics(
  diagnostics: readonly ts.Diagnostic[],
  relFile: string
): string {
  return diagnostics
    .filter((d) => d.category === ts.DiagnosticCategory.Error)
    .map((d) => {
      const msg = ts.flattenDiagnosticMessageText(d.messageText, "\n");
      if (d.file && d.start !== undefined) {
        const pos = d.file.getLineAndCharacterOfPosition(d.start);
        return `${relFile}:${pos.line + 1}:${pos.character + 1} - SyntaxError: ${msg}`;
      }
      return `${relFile} - SyntaxError: ${msg}`;
    })
    .join("\n");
}

function transpileSingleFile(
  source: string,
  relFile: string,
  knownRelFiles: Set<string>,
  isJavaScript: boolean
): { ok: true; code: string } | { ok: false; error: string } {
  const result = ts.transpileModule(source, {
    fileName: relFile,
    reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      allowJs: isJavaScript,
      experimentalDecorators: true,
      useDefineForClassFields: true,
      esModuleInterop: true,
      isolatedModules: false,
      verbatimModuleSyntax: false,
      sourceMap: false,
    },
    transformers: {
      before: [createRelativeImportTransformer(relFile, knownRelFiles)],
    },
  });

  const errorDiagnostics = (result.diagnostics ?? []).filter(
    (d) => d.category === ts.DiagnosticCategory.Error
  );
  if (errorDiagnostics.length > 0) {
    return {
      ok: false,
      error: formatTsDiagnostics(errorDiagnostics, relFile),
    };
  }

  return {
    ok: true,
    code: result.outputText,
  };
}

/**
 * Transpiles workspace TypeScript files, test entry file, and harness into pure ESM `.mjs`
 * modules inside `tmpDir` so enums, parameter properties, and extensionless/TS relative
 * imports work seamlessly on Node 22 without `--experimental-strip-types` limitations.
 */
export function prepareTranspiledJsWorkspace(opts: {
  tmpDir: string;
  materializedRelFiles: string[];
  harnessCode: string;
  testEntryRelFile?: string | null | undefined;
  testCodeContent?: string | undefined;
  language: "typescript" | "javascript";
}): TranspileResult {
  const knownRelFiles = new Set<string>(opts.materializedRelFiles);
  if (opts.testEntryRelFile) {
    knownRelFiles.add(opts.testEntryRelFile);
  }

  const allowedReadFiles = new Set<string>();

  // 1. Transpile workspace .ts/.mts/.tsx files
  for (const relFile of opts.materializedRelFiles) {
    const absSrcPath = path.resolve(opts.tmpDir, ...relFile.split("/"));
    allowedReadFiles.add(absSrcPath);
    const ext = path.posix.extname(relFile).toLowerCase();
    if (!TS_EXTENSIONS.has(ext) && !(opts.language === "javascript" && JS_EXTENSIONS.has(ext))) {
      continue;
    }

    const source = fs.readFileSync(absSrcPath, "utf8");

    if (TS_EXTENSIONS.has(ext)) {
      const transpiled = transpileSingleFile(source, relFile, knownRelFiles, false);
      if (!transpiled.ok) {
        return {
          ok: false,
          entryMjsPath: path.join(opts.tmpDir, "runner.mjs"),
          diagnosticError: transpiled.error,
        };
      }
      const targetMjsAbs = path.resolve(opts.tmpDir, ...toMjsRelativePath(relFile).split("/"));
      fs.mkdirSync(path.dirname(targetMjsAbs), { recursive: true });
      fs.writeFileSync(targetMjsAbs, transpiled.code, "utf8");
      allowedReadFiles.add(targetMjsAbs);
    }
  }

  // 2. Transpile optional module test entry file
  let testEntryMjsPath: string | undefined;
  if (opts.testEntryRelFile && opts.testCodeContent !== undefined) {
    const ext = path.posix.extname(opts.testEntryRelFile).toLowerCase();
    const isJsTest = JS_EXTENSIONS.has(ext) && opts.language === "javascript";
    const transpiledTest = transpileSingleFile(
      opts.testCodeContent,
      opts.testEntryRelFile,
      knownRelFiles,
      isJsTest
    );
    if (!transpiledTest.ok) {
      return {
        ok: false,
        entryMjsPath: path.join(opts.tmpDir, "runner.mjs"),
        diagnosticError: transpiledTest.error,
      };
    }

    const testMjsRel = TS_EXTENSIONS.has(ext)
      ? toMjsRelativePath(opts.testEntryRelFile)
      : isJsTest
      ? opts.testEntryRelFile.replace(/\.(?:js|jsx)$/i, ".mjs")
      : `${opts.testEntryRelFile}.mjs`;
    testEntryMjsPath = path.resolve(opts.tmpDir, ...testMjsRel.split("/"));
    fs.mkdirSync(path.dirname(testEntryMjsPath), { recursive: true });
    fs.writeFileSync(testEntryMjsPath, transpiledTest.code, "utf8");
    allowedReadFiles.add(testEntryMjsPath);
  }

  // 3. Build final runner.mjs from transpiled harness
  const finalHarnessSource = testEntryMjsPath
    ? opts.harnessCode.replace(
        '"__SANDBOX_TEST_ENTRY_PATH__"',
        JSON.stringify(testEntryMjsPath)
      )
    : opts.harnessCode;

  const harnessTranspiled = transpileSingleFile(
    finalHarnessSource,
    "runner.ts",
    knownRelFiles,
    opts.language === "javascript"
  );

  const entryMjsPath = path.join(opts.tmpDir, "runner.mjs");
  if (!harnessTranspiled.ok) {
    return {
      ok: false,
      entryMjsPath,
      diagnosticError: harnessTranspiled.error,
      ...(testEntryMjsPath ? { testEntryMjsPath } : {}),
    };
  }

  fs.writeFileSync(entryMjsPath, harnessTranspiled.code, "utf8");
  allowedReadFiles.add(entryMjsPath);
  return {
    ok: true,
    entryMjsPath,
    allowedReadFiles: Array.from(allowedReadFiles),
    ...(testEntryMjsPath ? { testEntryMjsPath } : {}),
  };
}
