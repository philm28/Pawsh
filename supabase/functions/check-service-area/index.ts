import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const HOME_ADDRESS = "4779 Newcastle Drive, Frisco, TX 75034";
const SERVICE_AREA_MINUTES = 30;
const EXTENDED_AREA_MINUTES = 45;
const OUT_OF_AREA_FLAT_FEE = 10;

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const { address, placeId } = await req.json();
    const destination = placeId ? `place_id:${placeId}` : address;

    if (!destination || typeof destination !== "string" || destination.trim().length < 3) {
      return new Response(
        JSON.stringify({ error: "Please select an address from the list." }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    const apiKey = Deno.env.get("GOOGLE_MAPS_API_KEY");
    if (!apiKey) {
      console.error("GOOGLE_MAPS_API_KEY is not set");
      return new Response(
        JSON.stringify({ error: "Service area check is not configured yet." }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    const params = new URLSearchParams({
      origins: HOME_ADDRESS,
      destinations: destination,
      mode: "driving",
      departure_time: "now",
      units: "imperial",
      key: apiKey,
    });

    const res = await fetch(
      `https://maps.googleapis.com/maps/api/distancematrix/json?${params.toString()}`,
    );
    const data = await res.json();

    if (data.status !== "OK") {
      console.error("Distance Matrix top-level error:", data.status, data.error_message);
      return new Response(
        JSON.stringify({ error: "Could not verify that address. Please pick it from the list and try again." }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    const element = data.rows?.[0]?.elements?.[0];

    if (!element || element.status !== "OK") {
      return new Response(
        JSON.stringify({ error: "Could not verify that address. Please pick it from the list and try again." }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    const durationSeconds = element.duration_in_traffic?.value ?? element.duration.value;
    const driveMinutes = Math.round(durationSeconds / 60);
    const distanceMiles = Math.round((element.distance.value / 1609.34) * 10) / 10;
    const withinServiceArea = driveMinutes <= SERVICE_AREA_MINUTES;
    const tooFar = driveMinutes > EXTENDED_AREA_MINUTES;
    const areaStatus = withinServiceArea ? "in_area" : tooFar ? "too_far" : "extended_area";

    return new Response(
      JSON.stringify({
        withinServiceArea,
        areaStatus,
        driveMinutes,
        distanceMiles,
        formattedAddress: data.destination_addresses?.[0] ?? destination,
        outOfAreaFee: areaStatus === "extended_area" ? OUT_OF_AREA_FLAT_FEE : null,
      }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  } catch (err) {
    console.error("check-service-area error:", err);
    return new Response(
      JSON.stringify({ error: "Something went wrong checking that address." }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  }
});