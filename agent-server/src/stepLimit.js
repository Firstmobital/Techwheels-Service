// Tool-step limits of one CLI turn, and recognising when a CLI hit its limit.

// An authorised live booking run walks a whole predefined DMS workflow
// (opportunity, follow-up, qualify, vehicle, quote, Sales Order, booking
// details, payment, final check, CRM write-back) in one CLI turn, with screen
// reads and checks between the steps: it gets more tool steps than a chat.
export const LIVE_BOOKING_CLI_TURNS = 90;
// The CLI stopped at its tool-step limit (Claude Code: "Reached maximum number of turns").
export const isStepLimitError = (message) => /maximum number of turns|max(imum)?[ _-]?turns|error_max_turns/i.test(String(message || ""));
