require("dotenv").config();

const dns = require("dns");
dns.setDefaultResultOrder("ipv4first");

const crypto = require("crypto");
const express = require("express");
const mongoose = require("mongoose");
const cors = require("cors");
const { sendError } = require("./utils/errorHandler");

const authRoutes = require("./routes/authRoutes");
const youtubeAuthRoutes = require("./routes/youtubeAuthRoutes");
const postRoutes = require("./routes/postRoutes");
const { startScheduler } = require("./services/scheduler");
const facebookAuthRoutes = require("./routes/facebookAuthRoutes");
const accountRoutes = require("./routes/accountRoutes");
const aiRoutes = require("./routes/aiRoutes");
const mediaRoutes = require("./routes/mediaRoutes");
const analyticsRoutes = require("./routes/analyticsRoutes");
const shortsRoutes = require("./routes/shortsRoutes"); // NAYA: AI Shorts
const { startShortsMaintenance } = require("./services/shorts/jobRunner"); // NAYA

process.on("unhandledRejection", (reason, promise) => {
  console.error("Unhandled Rejection at:", promise, "reason:", reason?.stack || reason);
});

process.on("uncaughtException", (error) => {
  console.error("Uncaught Exception thrown:", error?.stack || error);
});

const app = express();

app.use(cors());
app.use((req, res, next) => {
  const reqId = crypto.randomUUID().slice(0, 8);
  req.requestId = reqId;
  res.setHeader("X-Request-Id", reqId);
  next();
});
app.use(express.json());
app.use(express.static('public'));
app.use('/uploads', express.static('uploads'));

app.get("/", (req, res) => {
  res.json({
    message: "Social Media Scheduler API is running"
  });
});
app.use('/api/auth', authRoutes);
app.use('/api/auth/youtube', youtubeAuthRoutes);
app.use('/api/posts', postRoutes);
app.use('/api/auth/facebook', facebookAuthRoutes);
app.use('/api/accounts', accountRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/media', mediaRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/shorts', shortsRoutes); // NAYA: AI Shorts

app.use('/api', (req, res) => {
  res.status(404).json({
    message: "The requested resource was not found."
  });
});

app.use((err, req, res, next) => {
  return sendError(res, err, 'global');
});

mongoose
  .connect(process.env.MONGO_URI)
  .then(() => {
    console.log("MongoDB connected successfully");
    startScheduler(); // Scheduler ko start karna
    startShortsMaintenance(); // NAYA: adhoore jobs fix + purani cache saaf

    app.listen(process.env.PORT, () => {
      console.log(`Server running on http://localhost:${process.env.PORT}`);
    });
  })
  .catch((error) => {
    console.error("MongoDB connection failed:", error.message);
  });
