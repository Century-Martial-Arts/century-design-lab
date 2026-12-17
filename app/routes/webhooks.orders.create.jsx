import { authenticate } from "../shopify.server";

export const action = async ({ request }) => {
  const { payload, topic, shop } = await authenticate.webhook(request);

  console.log(`Received ${topic} webhook for ${shop}`);
  console.log(
    `Raw order payload for ${shop}: ${JSON.stringify(payload, null, 2)}`,
  );

  return new Response();
};
