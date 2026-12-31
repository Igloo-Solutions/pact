import { config } from "zod/v4/core";

/** Zod tests once whether it may compile checks with `new Function`. The page's script policy refuses that, which
 *  Zod handles, but the browser still reports it. Turning the test off keeps real reports easy to see. */
config({ jitless: true });
