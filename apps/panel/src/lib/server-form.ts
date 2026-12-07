/** Variablenfelder heißen "variables.<ENV_NAME>", passend zu den Feldfehlern der Actions. */
export const VARIABLE_FIELD_PREFIX = "variables.";

export function variableFieldName(envName: string): string {
  return `${VARIABLE_FIELD_PREFIX}${envName}`;
}

/** Liest alle Variablenfelder aus einem Formular (höchstens 200, Werte höchstens 4096 Zeichen). */
export function readVariableFields(formData: FormData): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of formData.entries()) {
    if (!key.startsWith(VARIABLE_FIELD_PREFIX) || typeof value !== "string") {
      continue;
    }
    if (Object.keys(result).length >= 200) {
      break;
    }
    result[key.slice(VARIABLE_FIELD_PREFIX.length)] = value.slice(0, 4096);
  }
  return result;
}
