/**
 * The optional supporter unlock, shown under a private link. Loaded only when
 * the server has payments switched on.
 */
const price = ({ cents, currency }) => `NZ$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}${currency === "nzd" ? "" : ` (${currency})`}`;

export function createExtras(payments, { call, hooks }) {
  const pretend = payments.mode === "pretend";
  const table = document.getElementById("privacyDevice")?.closest("tbody");
  if (table) {
    const row = table.insertRow();
    row.append(Object.assign(document.createElement("th"), { scope: "row", textContent: "Payments" }));
    row.insertCell().textContent = pretend
      ? "Pretend payments are switched on for testing. No money changes hands and no card details are asked for."
      : "Optional. You pay on Stripe's own page, which gets your card details; this site never sees them. Stripe is not told the gift's address.";
  }

  const button = (text, onClick, className = "") => {
    const b = Object.assign(document.createElement("button"), { type: "button", textContent: text, className });
    b.addEventListener("click", onClick);
    return b;
  };

  return {
    /** @param {(state:{expiresAt:number}) => void} changed */
    attach(box, record, changed, fail) {
      const panel = document.createElement("div");
      panel.className = "warning extras";
      box.append(panel);
      const path = `api/gifts/${record.id}`;
      const say = (text) => Object.assign(document.createElement("p"), { textContent: text, className: "sub" });
      const row = (...children) => {
        const div = document.createElement("div");
        div.className = "btns";
        div.append(...children);
        return div;
      };
      const label = pretend ? [say("Pretend payments: no money changes hands.")] : [];

      const attempt = (work) => async () => {
        fail("");
        try {
          await work();
        } catch (err) {
          fail(err.message);
        }
      };

      function paid(state) {
        changed(state);
        panel.replaceChildren(...label, say("Unlocked: kept for a year, and you can make a 4K reveal video."),
          row(button("Make 4K reveal video", hooks.openBigReveal, "primary")));
      }

      function offer() {
        panel.replaceChildren(
          ...label,
          say(`Support Mosaic, ${price(payments)}: keep this gift page for a year, and make a 4K reveal video. Everything else stays free.`),
          row(button(`Unlock for ${price(payments)}`, attempt(async () => {
            // Opened at once, while it still counts as the person's click.
            const tab = pretend ? null : window.open("", "_blank");
            let answer;
            try {
              answer = await call(`${path}/checkout`, { method: "POST", key: record.key });
            } catch (err) {
              tab?.close();
              throw err;
            }
            if (answer.url) {
              if (tab) {
                tab.opener = null;
                tab.location = answer.url;
              } else location.assign(answer.url);
              waiting();
            } else if (answer.pretend) {
              tab?.close();
              panel.replaceChildren(...label, say(`A real site would now ask for ${price(payments)}.`),
                row(button(`Pretend to pay ${price(payments)}`, attempt(async () => paid(await call(`${path}/pretend-pay`, { method: "POST", key: record.key }))), "primary"),
                  button("Cancel", offer, "ghost")));
            } else {
              tab?.close();
              paid(answer);
            }
          }), "primary"))
        );
      }

      function waiting() {
        panel.replaceChildren(say("Finish paying in the other tab, then check here."),
          row(button("Check payment", attempt(async () => {
            const state = await call(path, { key: record.key });
            if (state.paid) paid(state);
            else fail("No payment seen yet. It can take a minute.");
          }), "primary"), button("Back", offer, "ghost")));
      }

      offer();
      call(path, { key: record.key }).then((state) => state.paid && paid(state), () => {});
    },
  };
}
