/**
 * Cards authored for the pool but not in any built-in deck list. Deck
 * building (the simulator's pool) and `coverage.test.ts` both read this, so
 * a card added here is playable and is held to having every triggered and
 * activated ability exercised by a test.
 */
import type { CardInstance } from "../state.js";
import * as calmOgn from "./calm-ogn.js";
import * as champions from "./champions.js";
import * as chaosOgn from "./chaos-ogn.js";
import * as chaosUnl from "./chaos-unl.js";
import * as chaosSfd from "./chaos-sfd.js";
import * as chaosVen from "./chaos-ven.js";
import * as battlefieldsExtra from "./battlefields-extra.js";
import * as g_body_ogn from "./body-ogn.js";
import * as g_body_sfd from "./body-sfd.js";
import * as g_body_unl from "./body-unl.js";
import * as g_body_ven from "./body-ven.js";
import * as g_fury_ogn from "./fury-ogn.js";
import * as g_fury_sfd from "./fury-sfd.js";
import * as g_fury_unl from "./fury-unl.js";
import * as g_fury_ven from "./fury-ven.js";
import * as g_mind_ogn from "./mind-ogn.js";
import * as g_mind_sfd from "./mind-sfd.js";
import * as g_mind_unl from "./mind-unl.js";
import * as g_mind_ven from "./mind-ven.js";
import * as g_multi from "./multi.js";
import * as g_neutral from "./neutral.js";
import * as g_order_ogn from "./order-ogn.js";
import * as g_order_sfd from "./order-sfd.js";
import * as g_order_unl from "./order-unl.js";
import * as g_order_ven from "./order-ven.js";
import * as g_fury_rad from "./fury-rad.js";
import * as g_calm_rad from "./calm-rad.js";
import * as g_mind_rad from "./mind-rad.js";
import * as g_body_rad from "./body-rad.js";
import * as g_chaos_rad from "./chaos-rad.js";
import * as g_order_rad from "./order-rad.js";
import * as g_multi_rad from "./multi-rad.js";
import * as g_neutral_rad from "./neutral-rad.js";
import * as calmSfd from "./calm-sfd.js";
import * as calmUnl from "./calm-unl.js";
import * as calmVen from "./calm-ven.js";
import * as irelia from "./irelia.js";
import * as legends from "./legends.js";

function cardsOf(module: Record<string, unknown>): CardInstance[] {
  return Object.values(module).filter(
    (value): value is CardInstance =>
      typeof value === "object" &&
      value !== null &&
      typeof (value as { id?: unknown }).id === "string" &&
      typeof (value as { type?: unknown }).type === "string" &&
      Array.isArray((value as { abilities?: unknown }).abilities),
  );
}

export const COLLECTION: readonly CardInstance[] = [...cardsOf(calmOgn), ...cardsOf(calmUnl), ...cardsOf(calmSfd), ...cardsOf(calmVen), ...cardsOf(legends), ...cardsOf(champions), ...cardsOf(irelia), ...cardsOf(chaosOgn), ...cardsOf(chaosUnl), ...cardsOf(chaosSfd), ...cardsOf(chaosVen), ...cardsOf(battlefieldsExtra), ...cardsOf(g_body_ogn), ...cardsOf(g_body_sfd), ...cardsOf(g_body_unl), ...cardsOf(g_body_ven), ...cardsOf(g_fury_ogn), ...cardsOf(g_fury_sfd), ...cardsOf(g_fury_unl), ...cardsOf(g_fury_ven), ...cardsOf(g_mind_ogn), ...cardsOf(g_mind_sfd), ...cardsOf(g_mind_unl), ...cardsOf(g_mind_ven), ...cardsOf(g_multi), ...cardsOf(g_neutral), ...cardsOf(g_order_ogn), ...cardsOf(g_order_sfd), ...cardsOf(g_order_unl), ...cardsOf(g_order_ven), ...cardsOf(g_fury_rad), ...cardsOf(g_calm_rad), ...cardsOf(g_mind_rad), ...cardsOf(g_body_rad), ...cardsOf(g_chaos_rad), ...cardsOf(g_order_rad), ...cardsOf(g_multi_rad), ...cardsOf(g_neutral_rad)];
