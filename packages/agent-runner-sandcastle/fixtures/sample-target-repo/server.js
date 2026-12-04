// A tiny sample Target Repo app for the opt-in real Verifier test: a home page,
// a JSON greeting and a health check. It has no About page, on purpose.
const http = require("node:http");

const port = Number(process.env.PORT ?? 3000);

const server = http.createServer((request, response) => {
  if (request.url === "/health") {
    response.writeHead(200, { "Content-Type": "text/plain" });
    response.end("ok");
    return;
  }
  if (request.url === "/api/greeting") {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ greeting: "hello" }));
    return;
  }
  if (request.url === "/") {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end("<!doctype html><title>Sample</title><h1>Hello, factory</h1><p>A sample app.</p>");
    return;
  }
  response.writeHead(404, { "Content-Type": "text/plain" });
  response.end("not found");
});

server.listen(port, "127.0.0.1", () => console.log(`listening on http://127.0.0.1:${port}`));
