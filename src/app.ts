import express, { Application } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import cookieParser from 'cookie-parser';
import session from 'express-session';
import passport from 'passport';
import RedisStore from 'connect-redis';
import { initializeRedisClient, disconnectRedisClient } from './config/redis.config';
import swaggerUi from 'swagger-ui-express';
import { errorMiddleware } from './middleware/error.middleware';
import { APP_CONFIG } from './config/app.config';
import { swaggerSpec } from './config/swagger.config';
import { readLimiter, writeLimiter, authLimiter, adminLimiter } from './middleware/rate-limit.middleware';
import { csrfProtection } from './middleware/csrf.middleware';
import { configurePassport } from './config/passport.config';
import { AuthController } from './controllers/auth.controller';
import { AccountMergeService } from './services/account-merge.service';
import { LeagueController } from './controllers/league.controller';
import { UserService } from './services/user.service';
import { LeagueService } from './services/league.service';
import { PokemonService } from './services/pokemon.service';
import { Container } from 'typedi';
import AppDataSource from './config/database.config';
import { UserController } from './controllers/user.controller';
import { PokemonController } from './controllers/pokemon.controller';
import { AbilityService } from './services/ability.service';
import { AbilityController } from './controllers/ability.controller';
import { GameStatService } from './services/game-stat.service';
import { GameStatController } from './controllers/game-stat.controller';
import { GameService } from './services/game.service';
import { GameController } from './controllers/game.controller';
import { GenerationController } from './controllers/generation.controller';
import { GenerationService } from './services/generation.service';
import { ItemController } from './controllers/item.controller';
import { ItemService } from './services/item.service';
import { LeagueUserController } from './controllers/league-user.controller';
import { LeagueUserService } from './services/league-user.service';
import { MatchController } from './controllers/match.controller';
import { MatchService } from './services/match.service';
import { MoveController } from './controllers/move.controller';
import { MoveService } from './services/move.service';
import { NatureController } from './controllers/nature.controller';
import { NatureService } from './services/nature.service';
import { SeasonPokemonTeamController } from './controllers/season-pokemon-team.controller';
import { SeasonPokemonTeamService } from './services/season-pokemon-team.service';
import { PokemonTypeController } from './controllers/pokemon-type.controller';
import { PokemonTypeService } from './services/pokemon-type.service';
import { SeasonPokemonController } from './controllers/season-pokemon.controller';
import { SeasonPokemonService } from './services/season-pokemon.service';
import { SeasonController } from './controllers/season.controller';
import { SeasonService } from './services/season.service';
import { TeamController } from './controllers/team.controller';
import { TeamService } from './services/team.service';
import { TeamBuildController } from './controllers/team-build.controller';
import { TeamBuildService } from './services/team-build.service';
import { TeamBuildSetController } from './controllers/team-build-set.controller';
import { TeamBuildSetService } from './services/team-build-set.service';
import { TypeEffectiveController } from './controllers/type-effective.controller';
import { TypeEffectiveService } from './services/type-effective.service';
import { WeekController } from './controllers/week.controller';
import { WeekService } from './services/week.service';
import { isAdmin, isAuthenticated, isAuthReadAdminWrite, isAuthReadLeagueModWrite } from './middleware/auth.middleware';
import { SpecialMoveCategoryService } from './services/special-move-category.service';
import { SpecialMoveCategoryController } from './controllers/special-move-category.controller';
import { AdminService } from './services/admin.service';
import { AdminController } from './controllers/admin.controller';
import { DiscordService } from './services/discord.service';
import { DiscordController } from './controllers/discord.controller';
import { MatchAnalysisService } from './services/match-analysis.service';
import { MatchUploadController } from './controllers/match-upload.controller';
import { SeasonPokemonBulkController } from './controllers/season-pokemon-bulk.controller';

// Session lifetime, shared by the dev (MemoryStore) and prod (Redis) session configs.
// Combined with `rolling: true`, each authenticated request resets this countdown, so
// only users inactive for 30+ days are logged out.
const SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export class App {
  public app: Application;
  private discordService: DiscordService;
  private matchAnalysisService: MatchAnalysisService;
  private adminService: AdminService;
  private abilityService: AbilityService;
  private gameStatService: GameStatService;
  private gameService: GameService;
  private generationService: GenerationService;
  private itemService: ItemService;
  private leagueUserService: LeagueUserService;
  private leagueService: LeagueService;
  private matchService: MatchService;
  private moveService: MoveService;
  private natureService: NatureService;
  private seasonPokemonTeamService: SeasonPokemonTeamService;
  private pokemonTypeService: PokemonTypeService;
  private pokemonService: PokemonService;
  private seasonPokemonService: SeasonPokemonService;
  private seasonService: SeasonService;
  private specialMoveCategoryService: SpecialMoveCategoryService;
  private teamService: TeamService;
  private teamBuildService: TeamBuildService;
  private teamBuildSetService: TeamBuildSetService;
  private typeEffectiveService: TypeEffectiveService;
  private userService: UserService;
  private weekService: WeekService;

  constructor() {
    this.app = express();
  }

  public async initialize(): Promise<void> {
    await this.initializeMiddlewares();
    await this.initializeServices();
    await this.initializePassport();
    await this.initializeSession();
    await this.initializeSwagger();
    await this.initializeControllers();
    await this.initializeErrorHandling();
  }

  private async initializeMiddlewares(): Promise<void> {
    // Trust reverse proxy (Nginx, Vercel, AWS ALB, etc.)
    if (APP_CONFIG.isProduction) {
      this.app.set('trust proxy', 1);
    }

    // Security and logging middleware
    this.app.use(helmet());
    this.app.use(
      cors({
        origin: APP_CONFIG.isProduction
          ? (APP_CONFIG.clientUrl ? [APP_CONFIG.clientUrl] : [])
          : // Development: accept any localhost port so parallel worktrees can
            // each run their own frontend dev server on its own port.
            /^http:\/\/localhost:\d+$/,
        credentials: true,
      }),
    );
    this.app.use(morgan(APP_CONFIG.isProduction ? 'combined' : 'dev'));

    // Rate limiting (tiered: higher for reads, lower for writes)
    this.app.use(readLimiter);
    this.app.use(writeLimiter);

    // Cookie and body parsing middleware
    this.app.use(cookieParser());
    this.app.use(express.json({ limit: '1mb' }));
    this.app.use(express.urlencoded({ extended: true, limit: '1mb' }));
  }

  private async initializeSession(): Promise<void> {
    if (APP_CONFIG.isProduction) {
      await this.initializeRedis();
    } else {
      // Use MemoryStore for development
      this.app.use(
        session({
          secret: APP_CONFIG.sessionSecret,
          resave: false,
          saveUninitialized: false,
          rolling: true,
          cookie: {
            secure: false,
            httpOnly: true,
            sameSite: 'lax',
            maxAge: SESSION_MAX_AGE_MS,
          },
        }),
      );
    }

    // Initialize passport middleware
    this.app.use(passport.initialize());
    this.app.use(passport.session());

    // CSRF protection (after session so cookie context is established)
    this.app.use(csrfProtection);
  }

  private async initializeRedis(): Promise<void> {
    // Shared Redis client (also used by the reference-data cache — see redis.config.ts).
    let redisClient;
    try {
      redisClient = await initializeRedisClient();
      console.log('📦 Redis connected successfully');
    } catch (error) {
      console.error('❌ Redis connection failed:', error);
      throw error; // In production, we want to fail if Redis is not available
    }

    // Session middleware with Redis store
    const redisStore = new RedisStore({
      client: redisClient,
      prefix: 'draftmons:session:',
    });

    this.app.use(
      session({
        store: redisStore,
        secret: APP_CONFIG.sessionSecret,
        resave: false,
        saveUninitialized: false,
        rolling: true,
        cookie: {
          secure: APP_CONFIG.isProduction,
          httpOnly: true,
          sameSite: APP_CONFIG.isProduction ? 'none' : 'lax',
          maxAge: SESSION_MAX_AGE_MS,
        },
      }),
    );
  }

  private async initializeServices(): Promise<void> {
    // Initialize services
    this.discordService = Container.get(DiscordService);
    this.matchAnalysisService = Container.get(MatchAnalysisService);
    this.adminService = Container.get(AdminService);
    this.abilityService = Container.get(AbilityService);
    this.gameStatService = Container.get(GameStatService);
    this.gameService = Container.get(GameService);
    this.generationService = Container.get(GenerationService);
    this.itemService = Container.get(ItemService);
    this.leagueUserService = Container.get(LeagueUserService);
    this.leagueService = Container.get(LeagueService);
    this.matchService = Container.get(MatchService);
    this.moveService = Container.get(MoveService);
    this.natureService = Container.get(NatureService);
    this.seasonPokemonTeamService = Container.get(SeasonPokemonTeamService);
    this.pokemonTypeService = Container.get(PokemonTypeService);
    this.pokemonService = Container.get(PokemonService);
    this.seasonPokemonService = Container.get(SeasonPokemonService);
    this.seasonService = Container.get(SeasonService);
    this.specialMoveCategoryService = Container.get(SpecialMoveCategoryService);
    this.teamService = Container.get(TeamService);
    this.teamBuildService = Container.get(TeamBuildService);
    this.teamBuildSetService = Container.get(TeamBuildSetService);
    this.typeEffectiveService = Container.get(TypeEffectiveService);
    this.userService = Container.get(UserService);
    this.weekService = Container.get(WeekService);
  }

  private async initializePassport(): Promise<void> {
    // Configure passport with Google OAuth
    configurePassport(this.userService);
  }

  private async initializeSwagger(): Promise<void> {
    if (APP_CONFIG.isProduction) return;

    // Serve auth banner script as an external file (avoids Helmet CSP blocking inline scripts)
    this.app.get('/api-docs/auth.js', (_req, res) => {
      res.type('application/javascript').send(`
(function () {
  function getCookie(name) {
    var match = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
    return match ? decodeURIComponent(match[1]) : null;
  }

  function createBanner() {
    var banner = document.createElement('div');
    banner.id = 'swagger-auth-banner';
    banner.innerHTML = '<span>Checking auth...</span>';
    document.body.prepend(banner);
    return banner;
  }

  function updateBanner(banner, data) {
    if (data.isAuthenticated) {
      var name = data.user ? (data.user.displayName || data.user.email || 'User') : 'User';
      banner.innerHTML =
        '<span>Logged in as <strong>' + name + '</strong></span>' +
        '<button id="swagger-logout-btn">Logout</button>';
      document.getElementById('swagger-logout-btn').addEventListener('click', function () {
        var token = getCookie('XSRF-TOKEN');
        fetch('/api/auth/logout', {
          method: 'POST',
          credentials: 'include',
          headers: token ? { 'x-xsrf-token': token } : {},
        }).then(function () { location.reload(); });
      });
    } else {
      banner.innerHTML =
        '<span>Not authenticated</span>' +
        '<a href="/api/auth/google?redirect=swagger">Login with Google</a>';
    }
  }

  var banner = createBanner();
  fetch('/api/auth/status', { credentials: 'include' })
    .then(function (r) { return r.json(); })
    .then(function (data) { updateBanner(banner, data); })
    .catch(function () { updateBanner(banner, { isAuthenticated: false }); });
})();
`);
    });

    this.app.use(
      '/api-docs',
      swaggerUi.serve,
      swaggerUi.setup(swaggerSpec, {
        customCss: `
          .swagger-ui .topbar { display: none }
          #swagger-auth-banner {
            position: sticky; top: 0; z-index: 1000;
            display: flex; align-items: center; justify-content: space-between;
            padding: 10px 20px;
            background: #1b1b1b; color: #fff;
            font-family: sans-serif; font-size: 14px;
            border-bottom: 2px solid #61affe;
          }
          #swagger-auth-banner a {
            color: #61affe; text-decoration: none; font-weight: 600;
          }
          #swagger-auth-banner a:hover { text-decoration: underline; }
          #swagger-auth-banner button {
            background: #61affe; color: #fff; border: none;
            padding: 6px 14px; border-radius: 4px; cursor: pointer;
            font-size: 13px; font-weight: 600;
          }
          #swagger-auth-banner button:hover { background: #4a9aed; }
        `,
        customSiteTitle: 'Draftmons API Documentation',
        customJs: '/api-docs/auth.js',
        swaggerOptions: {
          // This function is serialized and runs in the browser, not on the server.
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          requestInterceptor: new Function('req',
            "var match = document.cookie.match(/(?:^|; )XSRF-TOKEN=([^;]*)/);" +
            "if (match) req.headers['x-xsrf-token'] = decodeURIComponent(match[1]);" +
            "return req;"
          ),
        },
      }),
    );
  }

  private async initializeControllers(): Promise<void> {
    // Create and set up controllers
    const adminController = new AdminController(this.adminService);
    const authController = new AuthController(this.userService, Container.get(AccountMergeService));
    const abilityController = new AbilityController(this.abilityService);
    const gameStatController = new GameStatController(this.gameStatService);
    const gameController = new GameController(this.gameService);
    const generationController = new GenerationController(this.generationService);
    const itemController = new ItemController(this.itemService);
    const leagueUserController = new LeagueUserController(this.leagueUserService);
    const leagueController = new LeagueController(this.leagueService, this.leagueUserService);
    const matchController = new MatchController(this.matchService);
    const moveController = new MoveController(this.moveService);
    const natureController = new NatureController(this.natureService);
    const seasonPokemonTeamController = new SeasonPokemonTeamController(this.seasonPokemonTeamService);
    const pokemonTypeController = new PokemonTypeController(this.pokemonTypeService);
    const pokemonController = new PokemonController(this.pokemonService);
    const seasonPokemonController = new SeasonPokemonController(this.seasonPokemonService);
    const seasonController = new SeasonController(this.seasonService);
    const specialMoveCategoryController = new SpecialMoveCategoryController(this.specialMoveCategoryService);
    const teamController = new TeamController(this.teamService);
    const teamBuildController = new TeamBuildController(this.teamBuildService);
    const teamBuildSetController = new TeamBuildSetController(this.teamBuildSetService);
    const typeEffectiveController = new TypeEffectiveController(this.typeEffectiveService);
    const userController = new UserController(this.userService);
    const weekController = new WeekController(this.weekService);

    // Set up Discord routes
    const discordController = new DiscordController();
    this.app.use('/api/discord', discordController.router);

    // Set up Match Upload routes (bespoke action controller)
    const matchUploadController = new MatchUploadController(this.matchAnalysisService);

    // Set up Season Pokemon Bulk Upsert routes (bespoke action controller)
    const seasonPokemonBulkController = new SeasonPokemonBulkController(this.seasonPokemonService);

    // Set up Admin routes (dedicated tight rate limit)
    this.app.use('/api/admin', adminLimiter, isAdmin, adminController.router);

    // Set up Auth routes (dedicated tight rate limit)
    this.app.use('/api/auth', authLimiter, authController.router);

    // Set up Admin data routes
    this.app.use('/api/ability', isAuthReadAdminWrite, abilityController.router);
    this.app.use('/api/game-stat', isAuthReadAdminWrite, gameStatController.router);
    this.app.use('/api/game', isAuthReadAdminWrite, gameController.router);
    this.app.use('/api/generation', isAuthReadAdminWrite, generationController.router);
    this.app.use('/api/item', isAuthReadAdminWrite, itemController.router);
    this.app.use('/api/league-user', isAuthReadAdminWrite, leagueUserController.router);
    this.app.use('/api/match', isAuthReadAdminWrite, matchController.router);
    this.app.use('/api/move', isAuthReadAdminWrite, moveController.router);
    this.app.use('/api/nature', isAuthReadAdminWrite, natureController.router);
    this.app.use('/api/season-pokemon-team', isAuthReadAdminWrite, seasonPokemonTeamController.router);
    this.app.use('/api/pokemon-type', isAuthReadAdminWrite, pokemonTypeController.router);
    this.app.use('/api/pokemon', isAuthReadAdminWrite, pokemonController.router);
    this.app.use('/api/season-pokemon', isAuthReadAdminWrite, seasonPokemonController.router);
    this.app.use('/api/season', isAuthReadAdminWrite, seasonController.router);
    this.app.use('/api/special-move-category', isAuthReadAdminWrite, specialMoveCategoryController.router);
    this.app.use('/api/team', isAuthReadAdminWrite, teamController.router);
    this.app.use('/api/team-build', isAuthenticated, teamBuildController.router);
    this.app.use('/api/team-build-set', isAuthenticated, teamBuildSetController.router);
    this.app.use('/api/type-effective', isAuthReadAdminWrite, typeEffectiveController.router);
    this.app.use('/api/user', userController.router);
    this.app.use('/api/week', isAuthReadAdminWrite, weekController.router);

    // Set up League routes
    this.app.use('/api/league', leagueController.router);
    this.app.use(
      '/api/league/:leagueId/game-stat',
      isAuthReadLeagueModWrite(),
      gameStatController.router,
    );
    this.app.use('/api/league/:leagueId/game', isAuthReadLeagueModWrite(), gameController.router);
    this.app.use(
      '/api/league/:leagueId/league-user',
      isAuthReadLeagueModWrite(),
      leagueUserController.router,
    );
    this.app.use('/api/league/:leagueId/match', isAuthReadLeagueModWrite(), matchController.router);
    this.app.use(
      '/api/league/:leagueId/season-pokemon',
      isAuthReadLeagueModWrite(),
      seasonPokemonController.router,
    );
    this.app.use(
      '/api/league/:leagueId/season',
      isAuthReadLeagueModWrite(),
      seasonController.router,
    );
    this.app.use('/api/league/:leagueId/team', isAuthReadLeagueModWrite(), teamController.router);
    this.app.use(
      '/api/league/:leagueId/season-pokemon-team',
      isAuthReadLeagueModWrite(),
      seasonPokemonTeamController.router,
    );
    this.app.use('/api/league/:leagueId/week', isAuthReadLeagueModWrite(), weekController.router);
    this.app.use('/api/league/:leagueId/match-upload', isAuthReadLeagueModWrite(), matchUploadController.router);
    this.app.use(
      '/api/league/:leagueId/season-pokemon-bulk',
      isAuthReadLeagueModWrite(),
      seasonPokemonBulkController.router,
    );

    // Health check route
    this.app.get('/health', async (req, res) => {
      try {
        await AppDataSource.query('SELECT 1');
        res.json({
          status: 'ok',
          db: 'connected',
          discord: this.discordService.getStatus(),
          time: new Date().toISOString(),
        });
      } catch {
        res.status(503).json({
          status: 'error',
          db: 'disconnected',
          discord: this.discordService.getStatus(),
          time: new Date().toISOString(),
        });
      }
    });
  }

  private async initializeErrorHandling(): Promise<void> {
    // Global error handler middleware
    this.app.use(errorMiddleware);
  }

  public async close(): Promise<void> {
    // Close database and Redis connections
    await disconnectRedisClient();
    await AppDataSource.destroy();
  }
}
