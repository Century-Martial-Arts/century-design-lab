import { useState } from "react";
import { SaveBar } from "@shopify/app-bridge-react";
import { useFetcher, useLoaderData, useRevalidator } from "react-router";
import { authenticate } from "../shopify.server";
import { loadArtwork, saveArtwork } from "../artwork-config.server";
import { availableCount, sameColor } from "../artwork-options";

export async function loader({ request }) {
  const { admin } = await authenticate.admin(request);
  return loadArtwork(admin, new URL(request.url).searchParams.get("id"));
}

export async function action({ request }) {
  const { admin } = await authenticate.admin(request);
  const id = new URL(request.url).searchParams.get("id");
  const result = await saveArtwork(admin, id, await request.json());
  return Response.json(result, { status: result.status || 200 });
}

export default function ArtworkEditor() {
  const artwork = useLoaderData();
  return (
    <s-page heading={artwork.title}>
      <s-link slot="breadcrumb-actions" href="/app/artworks">
        Artwork configurations
      </s-link>
      {artwork.imported ? (
        <Editor key={artwork.id} />
      ) : (
        <s-section>
          <s-paragraph>
            This product has no Design Lab artwork configuration.
          </s-paragraph>
        </s-section>
      )}
    </s-page>
  );
}

function Editor() {
  const { groups, rules: saved, digest, sourceDigest, id } = useLoaderData();
  const revision = JSON.stringify([sourceDigest, digest]);
  const [draft, setDraft] = useState(null);
  const rules = draft?.revision === revision ? draft.rules : saved;
  const save = useFetcher({ key: "save-artwork-" + id });
  const revalidator = useRevalidator();
  const remaining = availableCount(groups, rules);
  const changed =
    saved.length !== rules.length ||
    rules.some(
      (rule) =>
        !saved.some(
          (original) =>
            sameColor(original, rule.itemId, rule.color) &&
            original.sizeCode === rule.sizeCode,
        ),
    );
  const busy = save.state !== "idle";
  function toggle(itemId, color, size, enable) {
    const others = rules.filter(
      (rule) => !(sameColor(rule, itemId, color) && rule.sizeCode === size),
    );
    setDraft({
      revision,
      rules: enable ? others : [...others, { itemId, color, sizeCode: size }],
    });
  }
  return (
    <>
      <SaveBar id="artwork-options-save" open={changed}>
        <button
          variant="primary"
          disabled={!remaining || busy}
          loading={busy ? "" : undefined}
          onClick={() =>
            save.submit(
              { rules, digest, sourceDigest },
              { method: "post", encType: "application/json" },
            )
          }
        >
          Save
        </button>
        <button disabled={busy} onClick={() => setDraft(null)}>
          Discard
        </button>
      </SaveBar>
      <s-section heading="Availability">
        <s-box accessibilityRole="status">
          <s-paragraph>
            {remaining} purchasable combination{remaining === 1 ? "" : "s"}{" "}
            available.
          </s-paragraph>
        </s-box>
        {!remaining && (
          <s-banner
            tone="critical"
            heading="Keep at least one combination available"
          />
        )}
        {!busy && save.data?.ok && !changed && (
          <s-banner tone="success" heading="Artwork options saved" />
        )}
        {!busy && save.data?.error && (
          <s-banner tone="critical" heading="Changes could not be saved">
            <s-paragraph>{save.data.error}</s-paragraph>
            {save.data.status === 409 && (
              <s-button
                slot="secondary-actions"
                onClick={() => revalidator.revalidate()}
              >
                Reload artwork
              </s-button>
            )}
          </s-banner>
        )}
      </s-section>
      {groups.map(({ itemId, label: itemLabel, colors }) => (
        <s-section heading={itemLabel} key={itemId}>
          <s-stack gap="base">
            <s-text color="subdued">Item {itemId}</s-text>
            {colors.map(({ color, label: colorLabel, sizes }) => {
              const colorRules = rules.filter((rule) =>
                sameColor(rule, itemId, color),
              );
              const offered = !colorRules.some(
                (rule) => rule.sizeCode === undefined,
              );
              return (
                <s-box
                  key={color}
                  border="base"
                  borderRadius="base"
                  padding="base"
                >
                  <s-stack gap="base">
                    <s-checkbox
                      label={`Offer ${colorLabel}`}
                      accessibilityLabel={`Offer ${colorLabel} for ${itemLabel}`}
                      checked={offered || undefined}
                      disabled={busy || undefined}
                      onInput={(e) =>
                        toggle(
                          itemId,
                          color,
                          undefined,
                          e.currentTarget.checked,
                        )
                      }
                    />
                    <s-stack direction="inline" gap="base">
                      {sizes.map(({ size, label }) => (
                        <s-checkbox
                          key={size}
                          label={label}
                          accessibilityLabel={`${label}, ${colorLabel}, ${itemLabel}`}
                          checked={
                            (offered &&
                              !colorRules.some(
                                (rule) => rule.sizeCode === size,
                              )) ||
                            undefined
                          }
                          disabled={!offered || busy || undefined}
                          onInput={(e) =>
                            toggle(itemId, color, size, e.currentTarget.checked)
                          }
                        />
                      ))}
                    </s-stack>
                  </s-stack>
                </s-box>
              );
            })}
          </s-stack>
        </s-section>
      ))}
    </>
  );
}
