class AppError extends Error {
  constructor(message, status = 400, code) {
    super(message);
    this.name = "AppError";
    this.status = status;
    if (code) {
      this.code = code;
    }
  }
}

function isLikelyEnglish(text) {
  if (typeof text !== "string" || !text.trim()) return false;
  // If text contains common Hindi/Hinglish terms, consider it non-English
  const hinglishPattern = /\b(nahi|hona|chahiye|karo|karein|karke|gaya|gayi|diya|chuki|pehle|raha|rahi|baad|sab|sabhi|aur|ya|par|mein|ke|ki|ka|hai|hain|tha|thi|the|bhi|isliye|kyuki|waqt|dobara|shuru|khatam|itni|itna|lambi|bada|chhota|hissa|chuno|chuna)\b/i;
  return !hinglishPattern.test(text);
}

function friendlyMessage(error) {
  if (!error) {
    return {
      status: 500,
      message: "Something went wrong on our side. Please try again.",
      code: undefined,
    };
  }

  // 0. Explicit user-facing message set by the caller — always honour it.
  if (error.userMessage && typeof error.userMessage === "string" && error.userMessage.trim()) {
    return {
      status: Number(error.status) || 500,
      message: error.userMessage,
      code: error.shortsCode || error.code,
    };
  }

  const code = error.shortsCode || error.code;
  const status = Number(error.status || error.statusCode) || undefined;
  const errorName = error.name || "";
  const errorMessage = typeof error.message === "string" ? error.message : "";

  // 1. AppError or error.status < 500 with a developer-written message -> keep message (must be English)
  if (
    (error instanceof AppError || (status && status < 500)) &&
    errorMessage &&
    isLikelyEnglish(errorMessage)
  ) {
    return {
      status: status || 400,
      message: errorMessage,
      code,
    };
  }

  // 2. mongoose ValidationError
  if (errorName === "ValidationError") {
    return {
      status: 400,
      message: "Some of the details you entered are invalid. Please check and try again.",
      code,
    };
  }

  // 3. mongoose CastError
  if (errorName === "CastError") {
    return {
      status: 400,
      message: "Invalid request. Please refresh the page and try again.",
      code,
    };
  }

  // 4. Mongo duplicate key (code 11000)
  if (error.code === 11000 || error.code === "11000") {
    return {
      status: 409,
      message: "This record already exists.",
      code: error.code,
    };
  }

  // 5. JsonWebTokenError / TokenExpiredError
  if (errorName === "JsonWebTokenError" || errorName === "TokenExpiredError") {
    return {
      status: 401,
      message: "Your session has expired. Please log in again.",
      code,
    };
  }

  // 6. MulterError
  if (errorName === "MulterError") {
    if (error.code === "LIMIT_FILE_SIZE") {
      return {
        status: 413,
        message: "This file is too large. Please upload a smaller file.",
        code: error.code,
      };
    }
    return {
      status: 400,
      message: "File upload failed. Please try again.",
      code: error.code,
    };
  }

  // 7. axios/provider errors
  const responseStatus = error.response?.status;
  if (responseStatus === 401 || responseStatus === 403) {
    return {
      status: 502,
      message: "Your connected account needs to be reconnected.",
      code,
    };
  }
  if (responseStatus === 429) {
    return {
      status: 429,
      message: "Too many requests. Please wait a moment and try again.",
      code,
    };
  }
  const networkCodes = ["ECONNABORTED", "ETIMEDOUT", "ENOTFOUND", "ECONNREFUSED"];
  if (networkCodes.includes(error.code)) {
    return {
      status: 503,
      message: "We couldn't reach an external service. Please try again shortly.",
      code: error.code,
    };
  }

  // 8. message matching /yt-dlp|ffmpeg|ffprobe/i
  if (/yt-dlp|ffmpeg|ffprobe/i.test(errorMessage)) {
    return {
      status: 500,
      message: "Video processing failed. Please try another video or try again.",
      code,
    };
  }

  // 9. If status < 500 (e.g. 400, 404, 422) but message was Hinglish or empty
  if (status && status < 500) {
    return {
      status,
      message: errorMessage && isLikelyEnglish(errorMessage)
        ? errorMessage
        : "Invalid request. Please check and try again.",
      code,
    };
  }

  // 10. anything else -> 500 (Never expose raw error.message to the client for status >= 500)
  return {
    status: 500,
    message: "Something went wrong on our side. Please try again.",
    code,
  };
}

function logError(error, req, context) {
  const structuredLog = {
    timestamp: new Date().toISOString(),
    requestId: req?.requestId || null,
    method: req ? `${req.method} ${req.originalUrl || req.url}` : null,
    userId: req?.userId || null,
    context: context || null,
    errorName: error?.name || null,
    errorMessage: error?.message || null,
    stack: error?.stack || null,
    responseStatus: error?.response?.status || null,
    responseData: error?.response?.data || null,
    errorCode: error?.code || null,
  };
  console.error("[StructuredErrorLog]", JSON.stringify(structuredLog, null, 2));
}

function sendError(res, error, context) {
  const req = res?.req;
  logError(error, req, context);

  const friendly = friendlyMessage(error);
  const status = friendly.status || 500;
  const code = error?.shortsCode || error?.code || friendly.code;

  const payload = {
    message: friendly.message,
    code: code !== undefined ? code : undefined,
    requestId: req?.requestId || undefined,
    data: error?.data !== undefined ? error.data : undefined,
  };

  // If process.env.NODE_ENV !== 'production' OR process.env.DEBUG_ERRORS === 'true', also include debug
  const isDebug =
    process.env.NODE_ENV !== "production" ||
    process.env.DEBUG_ERRORS === "true";

  if (isDebug) {
    const stackLines = error?.stack ? error.stack.split("\n").slice(0, 5).join("\n") : undefined;
    payload.debug = {
      name: error?.name,
      message: error?.message,
      stack: stackLines,
      upstream: error?.response?.data,
    };
  }

  return res.status(status).json(payload);
}

module.exports = {
  AppError,
  friendlyMessage,
  logError,
  sendError,
};
