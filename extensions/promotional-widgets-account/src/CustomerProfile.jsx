import "@shopify/ui-extensions/preact";
import { render } from "preact";

// Customer Account promotional placement is intentionally disabled.
// Customer wallet, balance and transaction history are separate surfaces and
// remain untouched by this promotional widget extension.
export default function extension() {
  render(null, document.body);
}
