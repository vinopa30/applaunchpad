// The line to the app in the simulator or emulator. The app asks for its next step; the request stays open
// until there is one, and the following request is the app's answer that the step is on the screen.
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';

const MAX_BODY = 1024 * 1024;

export async function startControl() {
  const secret = randomBytes(12).toString('hex');
  let held = null; // the app's open request
  let waiter = null; // { step, resolve }

  const server = createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== `/${secret}`) {
      res.writeHead(404).end();
      return;
    }
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (part) => {
      body += part;
      if (body.length > MAX_BODY) req.destroy();
    });
    req.on('end', () => {
      let answer;
      try {
        answer = JSON.parse(body);
      } catch {
        res.writeHead(400).end();
        return;
      }
      // an answer to a step nobody waits for comes from an app that was given up on
      if (waiter?.step !== answer?.step) {
        res.writeHead(409).end();
        return;
      }
      held = res;
      const { resolve } = waiter;
      waiter = null;
      resolve(answer);
    });
  });
  await new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', done);
  });
  const { port } = server.address();

  const send = (value) => {
    held?.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    held = null;
  };
  const wait = (step, ms, why) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      waiter = null;
      reject(new Error(why));
    }, ms);
    waiter = { step, resolve: (answer) => { clearTimeout(timer); resolve(answer); } };
  });

  return {
    port,
    url: `http://localhost:${port}/${secret}`,
    // call before the app is opened, or its first word can come too early
    hello(ms) {
      send({ done: true });
      return wait(0, ms, `the app did not answer within ${ms / 1000} s (is it a build made with EXPO_PUBLIC_STORESHOOT=1, and is the scheme right?)`);
    },
    ask(step, ms) {
      const answer = wait(step.step, ms, `the app did not show "${step.scene ?? 'the marker'}" within ${ms / 1000} s (a hold that never ends, or a crash?)`);
      send(step);
      return answer;
    },
    close() {
      send({ done: true });
      server.close();
      server.closeAllConnections();
    },
  };
}
