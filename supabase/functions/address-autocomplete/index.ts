import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// Biases (doesn't restrict) results toward the Pawsh service area
const BIAS_LAT = 33.1507;
const BIAS_LNG = -96.8236;
const BIAS_RADIUS_METERS = 80000; // ~50 miles

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const { input, sessionToken } = await req.json();

    if (!input || typeof input !== "string" || input.trim().length < 3) {
      return new Response(JSON.stringify({ predictions: [] }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const apiKey = Deno.env.get("GOOGLE_MAPS_API_KEY");
    if (!apiKey) {
      console.error("GOOGLE_MAPS_API_KEY is not set");
      return new Response(JSON.stringify({ predictions: [], error: "Address lookup is not configured yet." }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const params = new URLSearchParams({
      input,
      key: apiKey,
      types: "address",
      components: "country:us",
      location: `${BIAS_LAT},${BIAS_LNG}`,
      radius: String(BIAS_RADIUS_METERS),
    });
    if (sessionToken) params.set("sessiontoken", sessionToken);

    const res = await fetch(`https://maps.googleapis.com/maps/api/place/autocomplete/json?${params.toString()}`);
    const data = await res.json();

    if (data.status !== "OK" && data.status !== "ZERO_RESULTS") {
      console.error("Places Autocomplete error:", data.status, data.error_message);
      return new Response(JSON.stringify({ predictions: [], error: "Address lookup isn't working right now." }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const predictions = (data.predictions ?? []).map((p: any) => ({
      description: p.description,
      placeId: p.place_id,
    }));

    return new Response(JSON.stringify({ predictions }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    console.error("address-autocomplete error:", err);
    return new Response(JSON.stringify({ predictions: [], error: "Something went wrong looking up that address." }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});