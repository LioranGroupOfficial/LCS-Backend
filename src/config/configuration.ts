export default () => ({
  nodeEnv: process.env.NODE_ENV || 'development',
  port: Number(process.env.PORT || 5000),
  appUrl: process.env.APP_URL || '',
  trustProxyHops: Number(process.env.TRUST_PROXY_HOPS || 1),
});

