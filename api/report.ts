import { receiveReport } from "../src/inbox/receive.js";

export default {
  fetch(request: Request) {
    return receiveReport(request);
  },
};
