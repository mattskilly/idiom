import { readFileSync } from "node:fs";
import { createServer } from "node:http";

const page = (name) =>
  readFileSync(new URL(`./${name}.html`, import.meta.url), "utf8");
createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://fixture");
  response.setHeader("content-type", "text/html");
  const name = url.pathname.slice(1) || "card";
  if (!["card", "rtl", "zoom", "broken"].includes(name)) {
    response.writeHead(404).end();
    return;
  }
  if (name === "card") {
    // The fixture hook: ?stress=long-text renders the project's own worst case.
    const long = url.searchParams.get("stress") === "long-text";
    response.end(
      page("card").replace(
        "{{NAME}}",
        long ? "Bartholomew Featherstonehaugh-Worthington" : "Ada Lovelace",
      ),
    );
    return;
  }
  response.end(page(name));
}).listen(Number(process.env.PORT), "127.0.0.1");
