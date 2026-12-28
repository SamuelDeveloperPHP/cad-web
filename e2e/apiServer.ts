// API dos testes ponta a ponta: o app de verdade (com o canal em tempo real) sobre PGlite, que some ao encerrar.
import { createServer } from "node:http";
import { makeTestApp } from "../apps/api/src/test/makeTestApp.js";

const port = Number(process.env.E2E_API_PORT ?? 5391);
const context = await makeTestApp();
const server = createServer(context.app);

context.realtime.attach(server);
server.listen(port, "127.0.0.1");
