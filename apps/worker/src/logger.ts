import { pino, type Logger } from "pino";

export function createLogger(level: string, pretty: boolean): Logger {
  return pino({
    level,
    base: { service: "gsp-worker" },
    timestamp: pino.stdTimeFunctions.isoTime,
    transport: pretty
      ? { target: "pino-pretty", options: { colorize: true, translateTime: "SYS:HH:MM:ss" } }
      : undefined,
  });
}
