export default () => ({
  port: parseInt(process.env.PORT ?? '3000', 10),
  nodeEnv: process.env.NODE_ENV ?? 'development',
  database: {
    url: process.env.NODE_ENV === 'production' ? process.env.DATABASE_URL : process.env.DATABASE_URL_TEST,
  },
  jwt: {
    accessSecret: process.env.JWT_ACCESS_SECRET,
    accessExpiresIn: process.env.JWT_ACCESS_EXPIRES_IN ?? '15m',
    refreshSecret: process.env.JWT_REFRESH_SECRET,
    refreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN ?? '7d',
  },
  frontendUrl: process.env.FRONTEND_URL ?? 'http://localhost:32206',
  storage: {
    type: process.env.STORAGE_TYPE ?? 'local',
    awsS3Bucket: process.env.AWS_S3_BUCKET,
    awsRegion: process.env.AWS_REGION,
    awsAccessKeyId: process.env.AWS_ACCESS_KEY_ID,
    awsSecretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  },
  firebase: {
    projectId: process.env.FIREBASE_PROJECT_ID,
  },
  googleMaps: {
    apiKey: process.env.GOOGLE_MAPS_API_KEY,
  },
  tilda: {
    webhookSecret: process.env.TILDA_WEBHOOK_SECRET,
  },
  payment: {
    manualRecipientPhone: process.env.PAYMENT_RECIPIENT_PHONE,
    halyk: {
      clientId: process.env.HALYK_CLIENT_ID,
      clientSecret: process.env.HALYK_CLIENT_SECRET,
      terminalId: process.env.HALYK_TERMINAL_ID,
    },
    kaspi: {
      aipayApiKey: process.env.KASPI_AIPAY_API_KEY,
    },
    freedom: {
      merchantId: process.env.FREEDOM_MERCHANT_ID,
      secretKey: process.env.FREEDOM_SECRET_KEY,
    },
  },
  geo: {
    geoapifyApiKey: process.env.GEOAPIFY_API_KEY,
    photonBaseUrl: process.env.PHOTON_BASE_URL ?? 'https://photon.komoot.io',
    nominatimBaseUrl:
      process.env.NOMINATIM_BASE_URL ?? 'https://nominatim.openstreetmap.org',
    nominatimEnabled: process.env.NOMINATIM_ENABLED !== 'false',
    userAgent: process.env.GEO_USER_AGENT ?? 'TapTamak/1.0 (address search)',
    timeoutMs: parseInt(process.env.GEO_TIMEOUT_MS ?? '4000', 10),
    centerLat: parseFloat(process.env.GEO_CENTER_LAT ?? '43.238949'),
    centerLng: parseFloat(process.env.GEO_CENTER_LNG ?? '76.889709'),
    // minLng,minLat,maxLng,maxLat — Almaty city with suburbs by default
    bbox: (() => {
      const [minLng, minLat, maxLng, maxLat] = (
        process.env.GEO_BBOX ?? '76.70,43.05,77.20,43.42'
      )
        .split(',')
        .map(Number);
      return { minLng, minLat, maxLng, maxLat };
    })(),
  },
  // Force update: apps below these versions must update before they can be used.
  // Raise one only after that version is live in the store. Set the variable to
  // an empty value to switch the limit off.
  mobileMinVersion: {
    android: (process.env.MOBILE_MIN_VERSION_ANDROID ?? '1.1.7') || null,
    ios: (process.env.MOBILE_MIN_VERSION_IOS ?? '1.1.7') || null,
  },
  legal: {
    termsVersion: process.env.LEGAL_TERMS_VERSION ?? '2026-06-28',
    privacyVersion: process.env.LEGAL_PRIVACY_VERSION ?? '2026-06-28',
  },
});
