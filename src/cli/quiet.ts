// Imported first by the CLI: hide Node's "SQLite is experimental" notice, which would
// otherwise print on every command. Other warnings still show.
const original = process.emitWarning.bind(process);
process.emitWarning = ((warning: string | Error, ...rest: any[]) => {
  const text = typeof warning === "string" ? warning : warning.message;
  const type = typeof rest[0] === "string" ? rest[0] : rest[0]?.type;
  if (type === "ExperimentalWarning" && /SQLite/i.test(text)) return;
  return (original as any)(warning, ...rest);
}) as typeof process.emitWarning;
export {};
