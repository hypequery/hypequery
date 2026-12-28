type WarningProcess = { emitWarning?: (message: string, options: { type: string; code: string }) => void };

/** Emits a coded process warning, or a console warning outside Node. */
export function emitProcessWarning(message: string, code: string): void {
  const proc = (globalThis as { process?: WarningProcess }).process;
  if (proc?.emitWarning) {
    proc.emitWarning(message, { type: 'HypequeryWarning', code });
  } else {
    console.warn(message);
  }
}
