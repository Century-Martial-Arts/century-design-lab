import { useFetcher } from "react-router";
import { authenticate } from "../shopify.server";
import { searchArtwork } from "../artwork-config.server";

export async function loader({ request }) {
  await authenticate.admin(request);
  return null;
}

export async function action({ request }) {
  const { admin, session } = await authenticate.admin(request);
  const form = await request.formData();
  const term = String(form.get("term") || "").trim();
  const page = Number(form.get("page") || 0);
  if (!term || !Number.isSafeInteger(page) || page < 0) {
    return Response.json(
      { error: "Enter a customer email, proof filename, or artwork number." },
      { status: 400 },
    );
  }
  return {
    term,
    page,
    ...(await searchArtwork(admin, session.shop, term, page)),
  };
}

export default function Artworks() {
  const search = useFetcher();
  const data = search.data;
  const busy = search.state !== "idle";
  const goToPage = (page) =>
    search.submit({ term: data.term, page }, { method: "post" });
  return (
    <s-page heading="Artwork configurations">
      <s-section heading="Find a proof">
        <search.Form
          method="post"
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
                event.target instanceof Element &&
              event.target.closest("s-text-field") &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              if (!busy) event.currentTarget.requestSubmit();
            }
          }}
        >
          <s-stack gap="base">
            <s-text-field
              label="Customer email, proof filename, or artwork number"
              name="term"
              required
              error={data?.error}
            />
            <s-stack direction="inline">
              <s-button
                type="submit"
                variant="primary"
                loading={busy || undefined}
              >
                Search
              </s-button>
            </s-stack>
          </s-stack>
        </search.Form>
      </s-section>
      {data?.results && (
        <s-section heading={`Results for ${data.term}`}>
          <s-stack gap="base">
            {data.results.length === 0 ? (
              <s-paragraph>No matching proofs on this page.</s-paragraph>
            ) : (
              <div role="list">
                {data.results.map((result) => (
                  <div key={result.id} role="listitem">
                    <s-stack
                      direction="inline"
                      gap="base"
                      paddingBlock="small"
                      alignItems="center"
                    >
                      {result.image && (
                        <s-thumbnail src={result.image} alt="" size="small" />
                      )}
                      <s-stack gap="small-200">
                        <s-link
                          href={`/app/artwork-editor?id=${result.id}`}
                          accessibilityLabel={`Edit options for ${result.filename}`}
                        >
                          {result.filename}
                        </s-link>
                        <s-stack
                          direction="inline"
                          gap="small"
                          alignItems="center"
                        >
                          {result.number && (
                            <s-text color="subdued">
                              Artwork {result.number}
                            </s-text>
                          )}
                          <s-badge
                            tone={
                              result.status === "ACTIVE" ? "success" : "auto"
                            }
                          >
                            {result.status.charAt(0) +
                              result.status.slice(1).toLowerCase()}
                          </s-badge>
                        </s-stack>
                      </s-stack>
                    </s-stack>
                  </div>
                ))}
              </div>
            )}
            {(data.page > 0 || data.more) && (
              <s-stack
                direction="inline"
                gap="small"
                accessibilityRole="navigation"
                accessibilityLabel="Search results pages"
              >
                <s-button
                  disabled={!data.page || busy || undefined}
                  onClick={() => goToPage(data.page - 1)}
                >
                  Previous
                </s-button>
                <s-button
                  disabled={!data.more || busy || undefined}
                  onClick={() => goToPage(data.page + 1)}
                >
                  Next
                </s-button>
              </s-stack>
            )}
          </s-stack>
        </s-section>
      )}
    </s-page>
  );
}
