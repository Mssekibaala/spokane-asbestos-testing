const ALLOWED_PROPERTY_TYPES = new Set([
  "residential",
  "rental",
  "commercial",
  "industrial",
  "other"
]);

const ALLOWED_REASONS = new Set([
  "material_concern",
  "before_building_work",
  "disturbed_material",
  "managed_property"
]);

const ALLOWED_CONTACT_METHODS = new Set(["email", "phone"]);

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });
}

function cleanString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function validateEnquiry(data) {
  const errors = {};

  const fullName = cleanString(data.full_name);
  const email = cleanString(data.email).toLowerCase();
  const phone = cleanString(data.phone);
  const zipCode = cleanString(data.zip_code);
  const propertyType = cleanString(data.property_type);
  const reason = cleanString(data.enquiry_reason);
  const description = cleanString(data.description);
  const preferredContact = cleanString(data.preferred_contact);

  if (!fullName || fullName.length > 120) {
    errors.full_name = "Enter your name (up to 120 characters).";
  }

  if (
    !email ||
    email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  ) {
    errors.email = "Enter a valid email address.";
  }

  if (phone) {
    const digits = phone.replace(/\D/g, "");
    if (digits.length < 10 || digits.length > 15) {
      errors.phone = "Enter a valid phone number.";
    }
  }

  if (!/^\d{5}(-\d{4})?$/.test(zipCode)) {
    errors.zip_code = "Enter a valid US ZIP code.";
  }

  if (!ALLOWED_PROPERTY_TYPES.has(propertyType)) {
    errors.property_type = "Choose a valid property type.";
  }

  if (!ALLOWED_REASONS.has(reason)) {
    errors.enquiry_reason = "Choose a valid reason for your enquiry.";
  }

  if (!description || description.length > 3000) {
    errors.description = "Describe your concern (up to 3,000 characters).";
  }

  if (!ALLOWED_CONTACT_METHODS.has(preferredContact)) {
    errors.preferred_contact = "Choose a preferred contact method.";
  } else if (preferredContact === "phone" && !phone) {
    errors.phone = "Enter a phone number if you prefer to be contacted by phone.";
  }

  if (data.share_consent !== true) {
    errors.share_consent = "Permission to share your enquiry is required.";
  }

  return {
    errors,
    values: {
      fullName,
      email,
      phone: phone || null,
      zipCode,
      propertyType,
      reason,
      description,
      preferredContact
    }
  };
}

async function verifyTurnstile(token, secret, hostname) {
  const body = new URLSearchParams({
    secret,
    response: token
  });

  const response = await fetch(
    "https://challenges.cloudflare.com/turnstile/v0/siteverify",
    {
      method: "POST",
      body,
      headers: {
        "Content-Type": "application/x-www-form-urlencoded"
      }
    }
  );

  if (!response.ok) return false;

  const result = await response.json();

  return (
    result.success === true &&
    result.hostname === hostname
  );
}

async function sendEnquiryNotification(env, enquiryId, reason, propertyType) {
  let notificationStatus = "failed";

  try {
    if (
      !env.CLOUDFLARE_ACCOUNT_ID ||
      !env.CLOUDFLARE_EMAIL_API_TOKEN ||
      !env.ENQUIRY_NOTIFICATION_TO ||
      !env.ENQUIRY_NOTIFICATION_FROM
    ) {
      throw new Error("Email notification configuration is incomplete.");
    }

    const response = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/email/sending/send`,
      {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${env.CLOUDFLARE_EMAIL_API_TOKEN}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          from: env.ENQUIRY_NOTIFICATION_FROM,
          to: [env.ENQUIRY_NOTIFICATION_TO],
          subject: "New website enquiry received",
          text: [
            "A new website enquiry has been saved.",
            "",
            `Reference: ${enquiryId}`,
            `Enquiry category: ${reason}`,
            `Property type: ${propertyType}`,
            "",
            "Please retrieve the enquiry through the private review process."
          ].join("\n")
        })
      }
    );

    const result = await response.json();

    const delivered = Array.isArray(result?.result?.delivered)
      && result.result.delivered.includes(env.ENQUIRY_NOTIFICATION_TO);

    const queued = Array.isArray(result?.result?.queued)
      && result.result.queued.includes(env.ENQUIRY_NOTIFICATION_TO);

    if (response.ok && result.success === true && (delivered || queued)) {
      notificationStatus = "sent";
    } else {
      console.error(
        "Enquiry email notification failed:",
        response.status,
        result.errors?.map(item => item.code)
      );
    }
  } catch (error) {
    console.error("Enquiry email notification failed:", error.message);
  }

  try {
    await env.ENQUIRIES_DB
      .prepare(`
        UPDATE enquiries
        SET
          notification_status = ?,
          notification_attempts = notification_attempts + 1,
          notification_sent_at = CASE
            WHEN ? = 'sent' THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            ELSE notification_sent_at
          END
        WHERE id = ?
      `)
      .bind(notificationStatus, notificationStatus, enquiryId)
      .run();
  } catch (error) {
    console.error("Enquiry notification tracking update failed:", error);
  }
}

async function sendVoiceAgentEnquiry(env, enquiryId, values) {
  const attemptedAt = new Date().toISOString();
  let deliveryStatus = "failed";
  let acceptedAt = null;
  let lastError = null;

  try {
    if (!env.VOICE_AGENT_BASE_URL || !env.VOICE_AGENT_API_KEY) {
      throw new Error("Voice Agent configuration is incomplete.");
    }

    const baseUrl = env.VOICE_AGENT_BASE_URL.replace(/\/+$/, "");

    const payload = {
      siteDomain: "spokane-asbestos-testing.com",
      enquiryId,
      submittedAt: attemptedAt,
      customer: {
        name: values.fullName,
        email: values.email,
        phone: values.phone || "",
        preferredContact: values.preferredContact
      },
      property: {
        zipCode: values.zipCode,
        type: values.propertyType
      },
      enquiry: {
        reason: values.reason,
        description: values.description
      }
    };

    const response = await fetch(
      `${baseUrl}/api/website-enquiries`,
      {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${env.VOICE_AGENT_API_KEY}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(8000)
      }
    );

    if (!response.ok) {
      throw new Error(`Voice Agent returned HTTP ${response.status}.`);
    }

    deliveryStatus = "accepted";
    acceptedAt = new Date().toISOString();
  } catch (error) {
    lastError = String(error.message || "Unknown delivery error").slice(0, 500);
    console.error("Voice Agent enquiry hand-off failed:", lastError);
  }

  try {
    await env.ENQUIRIES_DB
      .prepare(`
        UPDATE enquiries
        SET
          voice_agent_status = ?,
          voice_agent_attempts = voice_agent_attempts + 1,
          voice_agent_last_attempt_at = ?,
          voice_agent_accepted_at = CASE
            WHEN ? = 'accepted' THEN ?
            ELSE voice_agent_accepted_at
          END,
          voice_agent_last_error = ?
        WHERE id = ?
      `)
      .bind(
        deliveryStatus,
        attemptedAt,
        deliveryStatus,
        acceptedAt,
        lastError,
        enquiryId
      )
      .run();
  } catch (error) {
    console.error("Voice Agent delivery tracking update failed:", error.message);
  }
}

export async function onRequestPost(context) {
  const { request, env } = context;
  if (!env.ENQUIRIES_DB) {
    return jsonResponse(
      { success: false, message: "The enquiry service is temporarily unavailable." },
      503
    );
  }

  if (!env.TURNSTILE_SECRET_KEY) {
    return jsonResponse(
      { success: false, message: "The enquiry service is not yet configured." },
      503
    );
  }

  const contentType = request.headers.get("Content-Type") || "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return jsonResponse(
      { success: false, message: "A JSON request is required." },
      415
    );
  }

  const declaredLength = Number(request.headers.get("Content-Length") || 0);
  if (declaredLength > 10000) {
    return jsonResponse(
      { success: false, message: "The submission is too large." },
      413
    );
  }

  let rawBody;
  try {
    rawBody = await request.text();
  } catch {
    return jsonResponse(
      { success: false, message: "Unable to read the submission." },
      400
    );
  }

  if (new TextEncoder().encode(rawBody).length > 10000) {
    return jsonResponse(
      { success: false, message: "The submission is too large." },
      413
    );
  }

  let data;
  try {
    data = JSON.parse(rawBody);
  } catch {
    return jsonResponse(
      { success: false, message: "The submission format is invalid." },
      400
    );
  }

  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return jsonResponse(
      { success: false, message: "The submission format is invalid." },
      400
    );
  }

  // Honeypot: quietly discard automated submissions.
  if (cleanString(data.website)) {
    return jsonResponse({
      success: true,
      message: "Thank you. Your enquiry has been received."
    }, 202);
  }

  const { errors, values } = validateEnquiry(data);

  if (Object.keys(errors).length > 0) {
    return jsonResponse(
      { success: false, message: "Please check the highlighted fields.", errors },
      422
    );
  }

  const turnstileToken = cleanString(data.turnstile_token);
  if (!turnstileToken || turnstileToken.length > 2048) {
    return jsonResponse(
      { success: false, message: "Please complete the spam protection check." },
      400
    );
  }

  let turnstileValid = false;
  try {
    const hostname = new URL(request.url).hostname;
    turnstileValid = await verifyTurnstile(
      turnstileToken,
      env.TURNSTILE_SECRET_KEY,
      hostname
    );
  } catch (error) {
    console.error("Turnstile verification failed:", error);
  }

  if (!turnstileValid) {
    return jsonResponse(
      { success: false, message: "The spam protection check could not be verified. Please try again." },
      403
    );
  }

  const enquiryId = crypto.randomUUID();

  try {
    await env.ENQUIRIES_DB
      .prepare(`
        INSERT INTO enquiries (
          id,
          full_name,
          email,
          phone,
          zip_code,
          property_type,
          enquiry_reason,
          description,
          preferred_contact,
          share_consent,
          last_meaningful_contact_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      `)
      .bind(
        enquiryId,
        values.fullName,
        values.email,
        values.phone,
        values.zipCode,
        values.propertyType,
        values.reason,
        values.description,
        values.preferredContact
      )
      .run();
  } catch (error) {
    console.error("Enquiry database insert failed:", error);
    return jsonResponse(
      { success: false, message: "We could not save your enquiry. Please try again later." },
      500
    );
  }

  // The enquiry is safely stored. Notification failure must not affect visitor success.
  await sendEnquiryNotification(
    env,
    enquiryId,
    values.reason,
    values.propertyType
  );

  if (env.VOICE_AGENT_HANDOFF_ENABLED === "true") {
    context.waitUntil(sendVoiceAgentEnquiry(env, enquiryId, values));
  }

  return jsonResponse({
    success: true,
    message: "Thank you. Your enquiry has been received.",
    enquiry_id: enquiryId
  }, 201);
}
