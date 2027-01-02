import 'reflect-metadata';
import { App } from './app';
import { APP_CONFIG } from './config/app.config';
import { useContainer } from 'typeorm';
import { Container } from 'typedi';
import AppDataSource, { dataSourceOptions } from './config/database.config';
import { registerRepositories } from './config/repository.config';
import { DiscordService } from './services/discord.service';
import { NotificationService } from './services/notification.service';

// Express and the in-process Discord bot share this process. An uncaught error
// anywhere in that surface (a discord.js internal throw, a missed .catch(), a
// passport strategy callback) would otherwise crash Node in an undefined state
// and take the whole API down with it. Log and exit so Railway can restart cleanly.
process.on('uncaughtException', (error) => {
  console.error('💥 Uncaught exception — shutting down:', error);
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  console.error('💥 Unhandled promise rejection — shutting down:', reason);
  process.exit(1);
});

function validateProductionEnv(): void {
  if (APP_CONFIG.isProduction) {
    const required = [
      'GOOGLE_CLIENT_ID',
      'GOOGLE_CLIENT_SECRET',
      'GOOGLE_CALLBACK_URL',
      'CLIENT_URL',
    ];
    const missing = required.filter((key) => !process.env[key]);
    if (missing.length > 0) {
      throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
    }
  }

  // Warn if Discord OAuth2 vars are missing, in every environment (non-fatal — Discord
  // sign-in and linking answer `not_configured` instead of redirecting to Discord)
  const discordOAuthVars = ['DISCORD_CLIENT_ID', 'DISCORD_CLIENT_SECRET', 'DISCORD_CALLBACK_URL'];
  const missingDiscord = discordOAuthVars.filter((key) => !process.env[key]);
  if (missingDiscord.length > 0) {
    console.warn(
      `Warning: Missing Discord OAuth2 vars: ${missingDiscord.join(', ')} — Discord sign-in and account linking will not work`,
    );
  }

  // Prevent synchronize: true outside of development
  if (dataSourceOptions.synchronize && process.env.NODE_ENV !== 'development') {
    throw new Error(
      'TypeORM synchronize must not be enabled outside of development. ' +
      'Use migrations for schema changes in production/staging.',
    );
  }
}

async function bootstrap() {
  // Validate required env vars in production
  validateProductionEnv();

  // Configure TypeORM to use typedi container with fallback options for migrations
  useContainer(Container, { fallbackOnErrors: true, fallback: false });

  // Initialize database connection
  try {
    await AppDataSource.initialize();
    console.log('📦 Database connected successfully');

    // Register repositories
    registerRepositories();
  } catch (error) {
    console.error('❌ Database connection failed:', error);
    throw error;
  }

  // Initialize Discord bot (after DB + repos so LeagueRepository is available for presence count)
  const discordService = Container.get(DiscordService);
  await discordService.initialize();

  // Initialize NotificationService (registers event listeners before Express starts)
  const notificationService = Container.get(NotificationService);
  notificationService.initialize();

  // Create and initialize the app
  const app = new App();
  await app.initialize();

  // Start the server
  const server = app.app.listen(APP_CONFIG.port, () => {
    console.log(`🚀 DraftMons API server started on port ${APP_CONFIG.port}`);
    console.log(`🌍 Environment: ${APP_CONFIG.nodeEnv}`);
  });

  // Handle graceful shutdown
  const shutdown = async () => {
    console.log('📢 Shutting down server...');
    server.close(async () => {
      // Discord FIRST -- must destroy before Redis/DB
      await discordService.destroy();
      await app.close();
      console.log('👋 Server shut down successfully');
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

// Start the server
bootstrap().catch((error) => {
  console.error('❌ Failed to start server:', error);
  process.exit(1);
});
