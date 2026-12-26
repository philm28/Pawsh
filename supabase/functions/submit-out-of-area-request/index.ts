import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const ADMIN_EMAIL = "emmakmango@gmail.com";

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const { fullName, email, phone, address, driveMinutes, distanceMiles, outOfAreaFee } = await req.json();

    if (!address || !email) {
      return new Response(
        JSON.stringify({ error: "Address and email are required." }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const { error: insertError } = await supabase.from("out_of_area_requests").insert({
      full_name: fullName ?? null,
      email,
      phone: phone ?? null,
      address,
      drive_minutes: driveMinutes ?? null,
      distance_miles: distanceMiles ?? null,
      out_of_area_fee: outOfAreaFee ?? null,
    });

    if (insertError) {
      console.error("Insert error:", insertError);
      return new Response(
        JSON.stringify({ error: "Could not save your request. Please try again." }),
        { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    const resendApiKey = Deno.env.get("RESEND_API_KEY");
    if (resendApiKey) {
      try {
        const isWaitlist = outOfAreaFee === null || outOfAreaFee === undefined;
        const subject = isWaitlist
          ? "Waitlist request — outside service area"
          : "Out-of-area service request";
        const feeLine = isWaitlist
          ? `<p><strong>Type:</strong> Waitlist (too far for standard service — notify when available)</p>`
          : `<p><strong>Additional fee quoted:</strong> $${outOfAreaFee} per visit</p>`;

        await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${resendApiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            from: "Pawsh <notifications@pawsh-app.com>",
            to: [ADMIN_EMAIL],
            subject,
            html: `
              <h2>${subject}</h2>
              <p><strong>Name:</strong> ${fullName ?? "Not provided"}</p>
              <p><strong>Email:</strong> ${email}</p>
              <p><strong>Phone:</strong> ${phone ?? "Not provided"}</p>
              <p><strong>Address:</strong> ${address}</p>
              <p><strong>Drive time:</strong> ${driveMinutes ?? "?"} min (${distanceMiles ?? "?"} mi from home base)</p>
              ${feeLine}
            `,
          }),
        });
      } catch (emailErr) {
        console.error("Resend notification failed:", emailErr);
      }
    }

    return new Response(JSON.stringify({ success: true }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    console.error("submit-out-of-area-request error:", err);
    return new Response(
      JSON.stringify({ error: "Something went wrong. Please try again." }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  }
});