import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  PELICAN_FIXTURE_KEY,
  PELICAN_FIXTURE_SERVERS,
  pelicanFixtureResponse,
  type FixturePanel,
} from "../../packages/shared/src/pelican/fixture";

export { PELICAN_FIXTURE_KEY };

export interface FakePelican {
  url: string;
  /** Server-UUIDs dieses Laufs (die Testdatenbank wird nicht geleert) */
  uuids: Record<keyof typeof PELICAN_FIXTURE_SERVERS, string>;
  close: () => Promise<void>;
}

/**
 * Pelican- bzw. Pterodactyl-Application-API mit den Testdaten aus @gsp/shared (pelican/fixture.ts) auf einem freien Port.
 * Die Server-UUIDs werden pro Lauf ersetzt, damit wiederholte Läufe neue Server anlegen können.
 */
export async function startFakePelican(panel: FixturePanel = "pelican"): Promise<FakePelican> {
  const uuids = {
    gmod: randomUUID(),
    valheim: randomUUID(),
    broken: randomUUID(),
  };
  const replacements = (Object.keys(uuids) as (keyof typeof uuids)[]).map(
    (key) => [PELICAN_FIXTURE_SERVERS[key], uuids[key]] as const,
  );
  const server: Server = createServer((request, response) => {
    const result = pelicanFixtureResponse(
      request.method ?? "GET",
      request.url ?? "/",
      request.headers.authorization ?? null,
      PELICAN_FIXTURE_KEY,
      panel,
    );
    let body = result.body;
    for (const [from, to] of replacements) {
      body = body.replaceAll(from, to);
    }
    response.writeHead(result.status, { "Content-Type": result.contentType });
    response.end(body);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    uuids,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
          } else {
            resolve();
          }
        });
      }),
  };
}
