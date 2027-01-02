#!/usr/bin/env node
// The desk page (what the owner is asked outside a Store run), and a list of what is on it. There is no
// command that marks an ask: only the page does that.
import { cli } from '../lib/cli.mjs';
import { listAsks } from '../lib/desk.mjs';
import { unfinished } from '../lib/once.mjs';
import { DESK_PORT, startDesk } from '../desk/server.mjs';

const USAGE = `usage:
  sl-desk open [--port <number>]  [--dir <app folder>]
  sl-desk list [--part <part>]    [--dir <app folder>]`;

await cli('desk', USAGE, {
  open: {
    options: ['port'],
    async run({ dir, options }) {
      const port = options.port === undefined ? DESK_PORT : Number(options.port);
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`not a port: ${options.port}`);
      const desk = await startDesk(dir, { port });
      return { url: desk.url, port: desk.port, dir };
    },
  },
  list: {
    options: ['part'],
    run: ({ dir, options }) => ({
      asks: listAsks(dir, { part: options.part }).map(({ ask, state, changed, choice, note }) => ({ id: ask.id, part: ask.part, kind: ask.kind, title: ask.title, state, changed, choice, note })),
      unfinished: unfinished(dir),
    }),
  },
});
