import { Request, Response, NextFunction, Router } from 'express';
import passport from 'passport';
import crypto from 'crypto';
import { asyncHandler } from '../utils/error.utils';
import { isAuthenticated, AuthenticatedRequest } from '../middleware/auth.middleware';
import { validateDto } from '../middleware/validation.middleware';
import { plainToInstance } from 'class-transformer';
import { UserInputDto, UserOutputDto } from '../dtos/user.dto';
import { DevLoginInputDto } from '../dtos/dev-login.dto';
import { DevLinkInputDto } from '../dtos/dev-link.dto';
import { APP_CONFIG } from '../config/app.config';
import { UserService } from '../services/user.service';
import { AccountMergeService, StaleMergeError } from '../services/account-merge.service';
import { BaseError, ConflictError, ForbiddenError } from '../errors';
import {
  discordAvatarUrl,
  OAuthIdentity,
  OAuthMode,
  OAuthProvider,
  PendingMerge,
  providerIdKey,
  resolveOAuthIdentity,
} from '../utils/account-auth.utils';

/** Codes sent back to the frontend as `?error=` (link) or `?authError=` (login). */
type AuthErrorCode =
  | 'state_mismatch'
  | 'no_code'
  | 'token_exchange'
  | 'identity_fetch'
  | 'not_configured'
  | 'save_failed'
  | 'already_linked_self'
  | 'provider_already_set'
  | 'google_failed'
  | 'session_expired';

/** The auth fields this controller keeps in the session. */
interface AuthSession {
  oauthMode?: OAuthMode;
  discordOAuthState?: string;
  discordRedirect?: string;
  googleOAuthState?: string;
  googleRedirect?: string;
  pendingMerge?: PendingMerge;
}

type LinkOutcome =
  | { result: 'linked' | 'already_linked' | 'merge_pending'; redirect: string }
  | { error: AuthErrorCode };

const PENDING_MERGE_TTL_MS = 10 * 60 * 1000;
const SAFE_PATH = /^\/[a-zA-Z0-9/_-]*(\?[a-zA-Z0-9_=&.%-]*)?$/;

class NoPendingMergeError extends BaseError {
  constructor() {
    super('No pending merge', 404, 'NOT_FOUND');
  }
}

const authSession = (req: Request): AuthSession => req.session as unknown as AuthSession;

/** A `?redirect=` full URL on the client origin becomes its path; anything else is null. */
const clientPathFromRedirect = (redirect: string | undefined): string | null => {
  if (!redirect) return null;
  try {
    const url = new URL(redirect);
    if (url.origin === APP_CONFIG.clientUrl) return url.pathname + url.search;
  } catch {
    // Invalid URL — use the default
  }
  return null;
};

const safeClientPath = (path: string | undefined): string =>
  path && SAFE_PATH.test(path) ? path : '/home';

const isUniqueViolation = (err: any): boolean =>
  err?.code === '23505' ||
  (typeof err?.message === 'string' && err.message.toLowerCase().includes('duplicate'));

const discordConfigured = (): boolean =>
  !!APP_CONFIG.auth.discord.clientId &&
  !!APP_CONFIG.auth.discord.clientSecret &&
  // In production a missing callback URL would fall back to localhost.
  (!APP_CONFIG.isProduction || !!process.env.DISCORD_CALLBACK_URL);

export class AuthController {
  public router = Router();

  constructor(
    private userService: UserService,
    private accountMergeService: AccountMergeService,
  ) {
    this.initializeRoutes();
  }

  private initializeRoutes(): void {
    // Google OAuth routes
    this.router.get('/google', (req: Request, res: Response, next: NextFunction) => {
      const redirect = req.query.redirect as string | undefined;
      authSession(req).googleRedirect =
        redirect === 'swagger' ? 'swagger' : (clientPathFromRedirect(redirect) ?? '/home');
      this.redirectToGoogle(req, res, next, 'login');
    });

    this.router.get('/google/link', this.startGoogleLink);
    this.router.get('/google/callback', this.googleCallback);
    this.router.delete('/google', isAuthenticated, this.unlinkGoogle);

    // Discord OAuth routes
    this.router.get('/discord', this.startDiscordLogin);
    this.router.get('/discord/link', this.startDiscordLink);
    this.router.get('/discord/callback', this.discordCallback);
    this.router.delete('/discord', isAuthenticated, this.unlinkDiscord);

    // Account merge (staged by a link that hits another user's identity)
    this.router.get('/merge', isAuthenticated, this.getMergePreview);
    this.router.post('/merge', isAuthenticated, this.confirmMerge);
    this.router.delete('/merge', isAuthenticated, this.cancelMerge);

    // Session management routes
    this.router.get('/status', this.getAuthStatus);
    this.router.post('/logout', isAuthenticated, this.logout);

    // Dev-only identity simulation; handlers 403 outside development
    this.router.post('/dev-login', validateDto(DevLoginInputDto), this.devLogin);
    this.router.post('/dev-link', isAuthenticated, validateDto(DevLinkInputDto), this.devLink);
  }

  // -------------------------------------------------------------------------
  // Redirect helpers
  // -------------------------------------------------------------------------

  private profileUrl(userId: number, query: string): string {
    return `${APP_CONFIG.clientUrl}/user/${userId}?${query}`;
  }

  /** Where a failed callback sends the browser, by mode. */
  private failureRedirect(
    req: Request,
    mode: OAuthMode,
    provider: OAuthProvider,
    code: AuthErrorCode,
  ): string {
    const userId = (req.user as UserOutputDto | undefined)?.id;
    if (mode === 'link' && userId) {
      return this.profileUrl(userId, `linked=false&provider=${provider}&error=${code}`);
    }
    if (mode === 'link') {
      return `${APP_CONFIG.clientUrl}/?authError=session_expired`;
    }
    return `${APP_CONFIG.clientUrl}/?authError=${code}`;
  }

  /** Link-start routes are browser navigations: redirect instead of a 401 JSON page. */
  private linkStartUser(req: Request, res: Response): UserOutputDto | null {
    if (!req.isAuthenticated() || !req.user) {
      res.redirect(`${APP_CONFIG.clientUrl}/?authError=session_expired`);
      return null;
    }
    return req.user as UserOutputDto;
  }

  // -------------------------------------------------------------------------
  // Google
  // -------------------------------------------------------------------------

  startGoogleLink = (req: Request, res: Response, next: NextFunction): void => {
    const user = this.linkStartUser(req, res);
    if (!user) return;
    if (user.googleId) {
      res.redirect(this.profileUrl(user.id, 'linked=false&provider=google&error=already_linked_self'));
      return;
    }
    delete authSession(req).googleRedirect;
    this.redirectToGoogle(req, res, next, 'link');
  };

  /**
   * Redirects to Google's consent screen with a fresh single-use nonce as the
   * OAuth `state`. The callback refuses a code whose state does not match, so
   * a callback URL carrying someone else's code cannot be replayed in a
   * victim's session (which would link the attacker's Google to the victim).
   */
  private redirectToGoogle(req: Request, res: Response, next: NextFunction, mode: OAuthMode): void {
    const session = authSession(req);
    const state = crypto.randomBytes(32).toString('hex');
    session.googleOAuthState = state;
    session.oauthMode = mode;
    passport.authenticate('google', { scope: ['profile', 'email'], state })(req, res, next);
  }

  googleCallback = (req: Request, res: Response, next: NextFunction): void => {
    const session = authSession(req);
    const mode: OAuthMode = session.oauthMode ?? 'login';
    const sessionState = session.googleOAuthState;
    const loginRedirect = session.googleRedirect;
    // Nonce is single-use — delete it on success and failure alike.
    delete session.oauthMode;
    delete session.googleOAuthState;
    delete session.googleRedirect;

    const state = req.query.state as string | undefined;
    if (!state || state !== sessionState) {
      res.redirect(this.failureRedirect(req, mode, 'google', 'state_mismatch'));
      return;
    }

    passport.authenticate(
      'google',
      { session: false },
      (err: unknown, identity: OAuthIdentity | false | undefined) => {
        if (err || !identity) {
          res.redirect(this.failureRedirect(req, mode, 'google', 'google_failed'));
          return;
        }
        this.applyIdentity(req, res, mode, identity, loginRedirect).catch(next);
      },
    )(req, res, next);
  };

  unlinkGoogle = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    const user = req.user as UserOutputDto;
    if (!user.discordId) {
      throw new ConflictError("Google is this account's only sign-in method; link Discord first");
    }
    await this.userService.unlinkProvider(user.id, 'google');
    res.json({ message: 'Google account unlinked' });
  });

  // -------------------------------------------------------------------------
  // Discord
  // -------------------------------------------------------------------------

  /** Redirects to Discord's consent screen with a fresh single-use nonce. */
  private redirectToDiscord(req: Request, res: Response, mode: OAuthMode): void {
    const session = authSession(req);
    const state = crypto.randomBytes(32).toString('hex');
    session.discordOAuthState = state;
    session.oauthMode = mode;

    const params = new URLSearchParams({
      client_id: APP_CONFIG.auth.discord.clientId,
      redirect_uri: APP_CONFIG.auth.discord.callbackURL,
      response_type: 'code',
      scope: 'identify email',
      state,
    });
    res.redirect(`https://discord.com/oauth2/authorize?${params}`);
  }

  startDiscordLogin = (req: Request, res: Response): void => {
    if (!discordConfigured()) {
      res.redirect(`${APP_CONFIG.clientUrl}/?authError=not_configured`);
      return;
    }
    const path = clientPathFromRedirect(req.query.redirect as string | undefined);
    authSession(req).discordRedirect = safeClientPath(path ?? undefined);
    this.redirectToDiscord(req, res, 'login');
  };

  startDiscordLink = (req: Request, res: Response): void => {
    const user = this.linkStartUser(req, res);
    if (!user) return;
    if (user.discordId) {
      res.redirect(this.profileUrl(user.id, 'linked=false&provider=discord&error=already_linked_self'));
      return;
    }
    if (!discordConfigured()) {
      res.redirect(this.profileUrl(user.id, 'linked=false&provider=discord&error=not_configured'));
      return;
    }
    this.redirectToDiscord(req, res, 'link');
  };

  discordCallback = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const session = authSession(req);
    const mode: OAuthMode = session.oauthMode ?? 'login';
    delete session.oauthMode;

    const { code, state } = req.query as { code?: string; state?: string };
    const sessionState = session.discordOAuthState;
    const loginRedirect = session.discordRedirect;
    // Nonce is single-use — delete it on success and failure alike.
    delete session.discordOAuthState;
    delete session.discordRedirect;

    if (!state || state !== sessionState) {
      res.redirect(this.failureRedirect(req, mode, 'discord', 'state_mismatch'));
      return;
    }
    if (!code) {
      res.redirect(this.failureRedirect(req, mode, 'discord', 'no_code'));
      return;
    }

    const fetched = await this.fetchDiscordIdentity(code);
    if ('error' in fetched) {
      res.redirect(this.failureRedirect(req, mode, 'discord', fetched.error));
      return;
    }
    await this.applyIdentity(req, res, mode, fetched.identity, loginRedirect);
  });

  /** Exchanges the code and reads `/users/@me`. */
  private async fetchDiscordIdentity(
    code: string,
  ): Promise<{ identity: OAuthIdentity } | { error: AuthErrorCode }> {
    const tokenResponse = await fetch('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: APP_CONFIG.auth.discord.clientId,
        client_secret: APP_CONFIG.auth.discord.clientSecret,
        grant_type: 'authorization_code',
        code,
        redirect_uri: APP_CONFIG.auth.discord.callbackURL,
      }),
    });
    if (!tokenResponse.ok) return { error: 'token_exchange' };
    const tokenData = (await tokenResponse.json()) as { access_token: string };

    const identityResponse = await fetch('https://discord.com/api/users/@me', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    if (!identityResponse.ok) return { error: 'identity_fetch' };

    const me = (await identityResponse.json()) as {
      id: string;
      username: string;
      global_name?: string | null;
      avatar?: string | null;
      email?: string | null;
      verified?: boolean;
    };
    const name = me.global_name || me.username;
    return {
      identity: {
        provider: 'discord',
        providerId: me.id,
        // An unverified email is treated as none: no auto-link, not stored.
        email: me.verified === true && me.email ? me.email.trim().toLowerCase() : null,
        providerUsername: name,
        firstName: name,
        lastName: null,
        avatarUrl: discordAvatarUrl(me.id, me.avatar),
      },
    };
  }

  unlinkDiscord = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    const user = req.user as UserOutputDto;
    if (!user.googleId) {
      throw new ConflictError("Discord is this account's only sign-in method; link Google first");
    }
    await this.userService.unlinkProvider(user.id, 'discord');
    res.json({ message: 'Discord account unlinked' });
  });

  // -------------------------------------------------------------------------
  // Shared identity handling (both callbacks and dev-link)
  // -------------------------------------------------------------------------

  /**
   * Acts on a provider identity once it is known: logs in (or signs up) in
   * login mode, or links / stages a merge in link mode, and redirects.
   * `loginRedirect` is the stored Google or Discord path (or `swagger`).
   */
  private async applyIdentity(
    req: Request,
    res: Response,
    mode: OAuthMode,
    identity: OAuthIdentity,
    loginRedirect: string | undefined,
  ): Promise<void> {
    if (mode === 'link') {
      const outcome = await this.applyLink(req, identity);
      if ('error' in outcome) {
        res.redirect(this.failureRedirect(req, mode, identity.provider, outcome.error));
        return;
      }
      res.redirect(`${APP_CONFIG.clientUrl}${outcome.redirect}`);
      return;
    }

    let user;
    try {
      user = await this.loginIdentity(identity);
    } catch (err) {
      if (isUniqueViolation(err)) {
        res.redirect(this.failureRedirect(req, mode, identity.provider, 'save_failed'));
        return;
      }
      throw err;
    }

    // req.login regenerates the session: everything needed was read before this.
    await new Promise<void>((resolve, reject) => {
      req.login(user, (err) => (err ? reject(err) : resolve()));
    });

    if (loginRedirect === 'swagger') {
      res.redirect('/api-docs');
      return;
    }
    res.redirect(`${APP_CONFIG.clientUrl}${safeClientPath(loginRedirect)}`);
  }

  /** Login mode: resolves the identity to an existing or new user. */
  private async loginIdentity(identity: OAuthIdentity) {
    const owner = await this.userService.findByProviderId(identity.provider, identity.providerId);
    const emailOwner =
      !owner && identity.email
        ? await this.userService.findByEmailInsensitive(identity.email)
        : null;

    const resolution = resolveOAuthIdentity({
      mode: 'login',
      provider: identity.provider,
      providerId: identity.providerId,
      verifiedEmail: identity.email,
      sessionUserId: null,
      sessionUserProviderId: null,
      ownerOfProviderId: owner ? { id: owner.id } : null,
      ownerOfEmail: emailOwner
        ? { id: emailOwner.id, hasProvider: !!emailOwner[providerIdKey(identity.provider)] }
        : null,
    });
    if (
      resolution.action !== 'login' &&
      resolution.action !== 'link_then_login' &&
      resolution.action !== 'create'
    ) {
      throw new Error(`Unexpected login resolution: ${resolution.action}`);
    }
    return this.userService.findOrCreateFromOAuth(identity, resolution);
  }

  /** Link mode: attaches the identity to the session user, or stages a merge. */
  private async applyLink(req: Request, identity: OAuthIdentity): Promise<LinkOutcome> {
    const sessionUser = req.isAuthenticated() ? (req.user as UserOutputDto | undefined) : undefined;
    const key = providerIdKey(identity.provider);
    const owner = await this.userService.findByProviderId(identity.provider, identity.providerId);

    const resolution = resolveOAuthIdentity({
      mode: 'link',
      provider: identity.provider,
      providerId: identity.providerId,
      verifiedEmail: identity.email,
      sessionUserId: sessionUser?.id ?? null,
      sessionUserProviderId: sessionUser?.[key] ?? null,
      ownerOfProviderId: owner ? { id: owner.id } : null,
      ownerOfEmail: null,
    });

    const provider = identity.provider;
    switch (resolution.action) {
      case 'error':
        return { error: resolution.code === 'not_authenticated' ? 'session_expired' : resolution.code };
      case 'already_linked':
        return {
          result: 'already_linked',
          redirect: `/user/${sessionUser!.id}?linked=false&provider=${provider}&error=already_linked_self`,
        };
      case 'link':
        try {
          await this.userService.linkIdentity(resolution.userId, identity);
        } catch (err) {
          if (isUniqueViolation(err)) return { error: 'save_failed' };
          throw err;
        }
        return {
          result: 'linked',
          redirect: `/user/${resolution.userId}?linked=true&provider=${provider}`,
        };
      case 'merge_required':
        authSession(req).pendingMerge = {
          provider,
          providerId: identity.providerId,
          providerUsername: identity.providerUsername,
          email: identity.email,
          avatarUrl: identity.avatarUrl,
          sourceUserId: resolution.sourceUserId,
          targetUserId: resolution.targetUserId,
          expiresAt: new Date(Date.now() + PENDING_MERGE_TTL_MS).toISOString(),
        };
        return { result: 'merge_pending', redirect: `/user/${resolution.targetUserId}?merge=pending` };
      default:
        throw new Error(`Unexpected link resolution: ${resolution.action}`);
    }
  }

  // -------------------------------------------------------------------------
  // Merge
  // -------------------------------------------------------------------------

  /** The session's pending merge for this user, or a 404 (clearing a bad one). */
  private requirePendingMerge(req: Request): PendingMerge {
    const session = authSession(req);
    const pending = session.pendingMerge;
    const userId = (req.user as UserOutputDto).id;
    if (
      !pending ||
      new Date(pending.expiresAt).getTime() <= Date.now() ||
      pending.targetUserId !== userId
    ) {
      delete session.pendingMerge;
      throw new NoPendingMergeError();
    }
    return pending;
  }

  /** A stale merge (source gone or changed) clears the session before the 409. */
  private async withStaleMergeCleared<T>(req: Request, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof StaleMergeError) delete authSession(req).pendingMerge;
      throw err;
    }
  }

  getMergePreview = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    const pending = this.requirePendingMerge(req);
    const preview = await this.withStaleMergeCleared(req, () =>
      this.accountMergeService.preview(pending.targetUserId, pending),
    );
    res.json(preview);
  });

  confirmMerge = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    const pending = this.requirePendingMerge(req);
    const user = await this.withStaleMergeCleared(req, () =>
      this.accountMergeService.execute(pending.targetUserId, pending),
    );
    delete authSession(req).pendingMerge;
    res.json({
      message: 'Accounts merged',
      user: plainToInstance(UserOutputDto, user, {
        excludeExtraneousValues: true,
        groups: ['user.full', 'user.private'],
      }),
    });
  });

  cancelMerge = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    delete authSession(req).pendingMerge;
    res.json({ message: 'Merge cancelled' });
  });

  // -------------------------------------------------------------------------
  // Session
  // -------------------------------------------------------------------------

  getAuthStatus = asyncHandler(async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    if (req.isAuthenticated() && req.user) {
      res.json({
        isAuthenticated: true,
        user: plainToInstance(UserOutputDto, req.user, {
          excludeExtraneousValues: true,
          groups: ['user.full'],
        }),
      });
    } else {
      res.json({
        isAuthenticated: false,
      });
    }
  });

  devLogin = asyncHandler(
    async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      if (APP_CONFIG.isProduction) {
        return next(new ForbiddenError('Not available in production'));
      }

      const { email, isAdmin, googleId, discordId, discordUsername } =
        req.body as DevLoginInputDto;
      // Like isAdmin, the identity fields apply only when the user is created.
      const userInputDto = plainToInstance(UserInputDto, {
        email,
        firstName: 'Dev',
        lastName: 'Tester',
        isAdmin: isAdmin ?? false,
        googleId,
        discordId,
        discordUsername,
      });
      const user = await this.userService.findOrCreate({ email }, userInputDto, {
        leagueUsers: true,
      });

      await new Promise<void>((resolve, reject) => {
        req.login(user, (err) => {
          if (err) return reject(err);
          resolve();
        });
      });

      res.json({
        isAuthenticated: true,
        user: plainToInstance(UserOutputDto, user, {
          excludeExtraneousValues: true,
          groups: ['user.full', 'user.private'],
        }),
      });
    },
  );

  devLink = asyncHandler(async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (APP_CONFIG.isProduction) {
      return next(new ForbiddenError('Not available in production'));
    }

    const { provider, providerId, providerUsername, email } = req.body as DevLinkInputDto;
    const normalizedEmail = email ? email.trim().toLowerCase() : null;
    const identity: OAuthIdentity = {
      provider,
      providerId,
      email: normalizedEmail,
      providerUsername: provider === 'google' ? normalizedEmail : (providerUsername ?? null),
      firstName: provider === 'discord' ? (providerUsername ?? null) : null,
      lastName: null,
      avatarUrl: null,
    };

    const outcome = await this.applyLink(req, identity);
    if ('error' in outcome) {
      if (outcome.error === 'provider_already_set') {
        throw new ConflictError(
          `This account already has a different ${provider === 'google' ? 'Google' : 'Discord'} login`,
        );
      }
      throw new ConflictError(`Link failed: ${outcome.error}`);
    }
    res.json(outcome);
  });

  logout = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    await new Promise<void>((resolve, reject) => {
      req.logout((err) => {
        if (err) return reject(err);
        req.session.destroy((err) => {
          if (err) return reject(err);
          resolve();
        });
      });
    });

    res.clearCookie('connect.sid');
    res.json({
      message: 'Logged out successfully',
    });
  });

  /**
   * @swagger
   * tags:
   *   name: Authentication
   *   description: User authentication, provider linking, account merge and session management
   *
   * components:
   *   schemas:
   *     AuthStatus:
   *       type: object
   *       properties:
   *         isAuthenticated:
   *           type: boolean
   *         user:
   *           $ref: '#/components/schemas/User'
   *     AuthResponse:
   *       type: object
   *       properties:
   *         message:
   *           type: string
   *     DevLinkResult:
   *       type: object
   *       properties:
   *         result:
   *           type: string
   *           enum: [linked, already_linked, merge_pending]
   *         redirect:
   *           type: string
   *           description: Client path the real OAuth callback would have redirected to
   *           example: "/user/1?merge=pending"
   *     AccountMergePreview:
   *       type: object
   *       properties:
   *         provider:
   *           type: string
   *           enum: [google, discord]
   *         providerUsername:
   *           type: string
   *           nullable: true
   *           description: The Discord name, or the Google email
   *           example: "ash_ketchum"
   *         source:
   *           type: object
   *           description: The account that would be merged into yours and deleted
   *           properties:
   *             id: { type: integer, example: 2 }
   *             firstName: { type: string, nullable: true, example: "Ash" }
   *             lastName: { type: string, nullable: true, example: null }
   *             email: { type: string, nullable: true, example: null }
   *             discordUsername: { type: string, nullable: true, example: "ash_ketchum" }
   *             showdownUsername: { type: string, nullable: true, example: "AshKetchum" }
   *             avatarUrl: { type: string, nullable: true }
   *         leagues:
   *           type: array
   *           items:
   *             type: object
   *             properties:
   *               leagueId: { type: integer, example: 1 }
   *               leagueName: { type: string, example: "Kanto Draft League" }
   *               isModerator: { type: boolean, example: false }
   *         teams:
   *           type: array
   *           items:
   *             type: object
   *             properties:
   *               teamId: { type: integer, example: 7 }
   *               teamName: { type: string, example: "Pallet Town Pikachus" }
   *               seasonId: { type: integer, example: 3 }
   *               seasonName: { type: string, example: "Season 3" }
   *               leagueName: { type: string, example: "Kanto Draft League" }
   *         teamBuildCount:
   *           type: integer
   *           example: 2
   *         renamedBuilds:
   *           type: array
   *           items:
   *             type: object
   *             properties:
   *               from: { type: string, example: "Rain Team" }
   *               to: { type: string, example: "Rain Team (merged)" }
   *         blockers:
   *           type: array
   *           items:
   *             type: object
   *             properties:
   *               code:
   *                 type: string
   *                 enum: [same_season_team, duplicate_provider, showdown_username_conflict]
   *               message:
   *                 type: string
   *         canMerge:
   *           type: boolean
   *         expiresAt:
   *           type: string
   *           format: date-time
   */

  /**
   * @swagger
   * /api/auth/google:
   *   get:
   *     tags:
   *       - Authentication
   *     summary: Sign in (or sign up) with Google
   *     description: Redirects to Google's OAuth consent screen in login mode. Pass `?redirect=swagger` to return to `/api-docs`, or a full client URL to return there. A verified email matching an account without a Google login links to that account.
   *     parameters:
   *       - in: query
   *         name: redirect
   *         schema:
   *           type: string
   *         description: "\"swagger\", or a full URL on the client origin to return to after login"
   *     responses:
   *       302:
   *         description: Redirect to Google OAuth
   *   delete:
   *     tags:
   *       - Authentication
   *     summary: Unlink Google
   *     description: Clears googleId for the authenticated user and keeps their email. Refused when Google is the only sign-in method.
   *     security:
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: Google account unlinked
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/AuthResponse'
   *       401:
   *         description: Unauthorized — must be logged in
   *       409:
   *         description: Google is the account's only sign-in method
   */

  /**
   * @swagger
   * /api/auth/google/link:
   *   get:
   *     tags:
   *       - Authentication
   *     summary: Link a Google account to the signed-in user
   *     description: Starts Google OAuth in link mode; the session user stays signed in. Without a session, redirects to `/?authError=session_expired`. If the user already has a Google login, redirects to their profile with `error=already_linked_self`.
   *     security:
   *       - sessionAuth: []
   *     responses:
   *       302:
   *         description: Redirect to Google OAuth, or back to the client with an error
   */

  /**
   * @swagger
   * /api/auth/google/callback:
   *   get:
   *     tags:
   *       - Authentication
   *     summary: Google OAuth callback
   *     description: |
   *       The one registered callback for both modes, chosen by the session's oauthMode (login when missing).
   *       Login: signs in, links by verified email, or creates the user, then redirects to the stored path (a `state` that does not match the session nonce is refused)
   *       (`/?authError=google_failed` on failure). Link: redirects to `/user/{id}?linked=true&provider=google`,
   *       `?linked=false&provider=google&error=<code>`, or `?merge=pending` when the Google account belongs to another user.
   *     responses:
   *       302:
   *         description: Redirect to the client
   */

  /**
   * @swagger
   * /api/auth/discord:
   *   get:
   *     tags:
   *       - Authentication
   *     summary: Sign in (or sign up) with Discord
   *     description: Public. Redirects to Discord's consent screen (scope `identify email`) in login mode with a single-use state nonce. When the Discord OAuth vars are not configured, redirects to `/?authError=not_configured` instead.
   *     parameters:
   *       - in: query
   *         name: redirect
   *         schema:
   *           type: string
   *         description: Full URL on the client origin to return to after login
   *     responses:
   *       302:
   *         description: Redirect to Discord OAuth2, or back to the client with an error
   *   delete:
   *     tags:
   *       - Authentication
   *     summary: Unlink Discord
   *     description: Clears discordId and discordUsername for the authenticated user. Refused when Discord is the only sign-in method.
   *     security:
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: Discord account unlinked
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/AuthResponse'
   *       401:
   *         description: Unauthorized — must be logged in
   *       409:
   *         description: Discord is the account's only sign-in method
   */

  /**
   * @swagger
   * /api/auth/discord/link:
   *   get:
   *     tags:
   *       - Authentication
   *     summary: Link a Discord account to the signed-in user
   *     description: Starts Discord OAuth in link mode. Without a session, redirects to `/?authError=session_expired`; with a Discord login already, to the profile with `error=already_linked_self`; when Discord OAuth is not configured, to the profile with `error=not_configured`.
   *     security:
   *       - sessionAuth: []
   *     responses:
   *       302:
   *         description: Redirect to Discord OAuth2, or back to the client with an error
   */

  /**
   * @swagger
   * /api/auth/discord/callback:
   *   get:
   *     tags:
   *       - Authentication
   *     summary: Discord OAuth callback
   *     description: |
   *       Validates the state nonce, exchanges the code and reads the Discord identity, then acts by the session's
   *       oauthMode (login when missing). Login: signs in, links by verified email, or creates the user, then
   *       redirects to the stored path (`/?authError=<code>` on failure). Link: redirects to
   *       `/user/{id}?linked=true&provider=discord`, `?linked=false&provider=discord&error=<code>`, or
   *       `?merge=pending` when the Discord account belongs to another user.
   *     parameters:
   *       - in: query
   *         name: code
   *         schema:
   *           type: string
   *         description: Authorization code from Discord
   *       - in: query
   *         name: state
   *         schema:
   *           type: string
   *         description: CSRF state nonce for validation
   *     responses:
   *       302:
   *         description: Redirect to the client
   */

  /**
   * @swagger
   * /api/auth/merge:
   *   get:
   *     tags:
   *       - Authentication
   *     summary: Preview the pending account merge
   *     description: Shows what merging the account that owns the just-linked identity into yours would move, and any blockers. Pending merges expire after 10 minutes.
   *     security:
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: Merge preview
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/AccountMergePreview'
   *       404:
   *         description: No pending merge (none, expired, or staged for another user)
   *       409:
   *         description: The merge is no longer valid; link again
   *   post:
   *     tags:
   *       - Authentication
   *     summary: Confirm the pending account merge
   *     description: Re-plans inside one transaction and moves the other account's league memberships, teams and team builds into yours, then deletes it. The session stays yours.
   *     security:
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: Accounts merged
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 message:
   *                   type: string
   *                   example: "Accounts merged"
   *                 user:
   *                   $ref: '#/components/schemas/User'
   *       404:
   *         description: No pending merge
   *       409:
   *         description: The merge is blocked, or no longer valid
   *   delete:
   *     tags:
   *       - Authentication
   *     summary: Cancel the pending account merge
   *     security:
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: Pending merge cleared
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/AuthResponse'
   */

  /**
   * @swagger
   * /api/auth/status:
   *   get:
   *     tags:
   *       - Authentication
   *     summary: Get authentication status
   *     description: Returns the current authentication status and user information (including hasGoogleLinked and hasDiscordLinked) if authenticated
   *     responses:
   *       200:
   *         description: Authentication status
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/AuthStatus'
   */

  /**
   * @swagger
   * /api/auth/dev-login:
   *   post:
   *     tags:
   *       - Authentication
   *     summary: Dev-only login (bypasses OAuth)
   *     description: Finds or creates a user by email and logs them in directly, without OAuth. Returns 403 outside of development (`NODE_ENV=production`). Intended for local dev and automated browser verification only.
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required:
   *               - email
   *             properties:
   *               email:
   *                 type: string
   *                 format: email
   *               isAdmin:
   *                 type: boolean
   *                 description: Only applied when the user is first created.
   *               googleId:
   *                 type: string
   *                 description: Only applied when the user is first created.
   *               discordId:
   *                 type: string
   *                 description: Only applied when the user is first created.
   *               discordUsername:
   *                 type: string
   *                 description: Only applied when the user is first created.
   *     responses:
   *       200:
   *         description: Logged in successfully
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/AuthStatus'
   *       403:
   *         description: Not available in production
   */

  /**
   * @swagger
   * /api/auth/dev-link:
   *   post:
   *     tags:
   *       - Authentication
   *     summary: Dev-only provider link (bypasses OAuth)
   *     description: Runs the same link resolution as the OAuth callbacks for the given identity, for the signed-in user. Returns 403 outside of development.
   *     security:
   *       - sessionAuth: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required:
   *               - provider
   *               - providerId
   *             properties:
   *               provider:
   *                 type: string
   *                 enum: [google, discord]
   *               providerId:
   *                 type: string
   *                 example: "80351110224678912"
   *               providerUsername:
   *                 type: string
   *                 example: "ash_ketchum"
   *               email:
   *                 type: string
   *                 format: email
   *     responses:
   *       200:
   *         description: Link result
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/DevLinkResult'
   *       403:
   *         description: Not available in production
   *       409:
   *         description: The account already has a different id for this provider
   */

  /**
   * @swagger
   * /api/auth/logout:
   *   post:
   *     tags:
   *       - Authentication
   *     summary: Logout user
   *     security:
   *       - sessionAuth: []
   *     responses:
   *       200:
   *         description: Logout successful
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/AuthResponse'
   *       401:
   *         description: Unauthorized
   */
}
