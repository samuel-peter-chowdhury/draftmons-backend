import passport from 'passport';
import { Strategy as GoogleStrategy } from 'passport-google-oauth20';
import { APP_CONFIG } from './app.config';
import { UserService } from '../services/user.service';
import { UserOutputDto } from '../dtos/user.dto';
import { plainToInstance } from 'class-transformer';
import { NotFoundError } from '../errors';
import { OAuthIdentity } from '../utils/account-auth.utils';

export const configurePassport = (userService: UserService): void => {
  // Google OAuth2.0 strategy. The verify callback only turns the Google profile
  // into a provider identity; the /google/callback route decides what it means
  // (login, link or merge, per req.session.oauthMode) so link mode never
  // replaces the session user.
  passport.use(
    new GoogleStrategy(
      {
        clientID: APP_CONFIG.auth.google.clientID,
        clientSecret: APP_CONFIG.auth.google.clientSecret,
        callbackURL: APP_CONFIG.auth.google.callbackURL,
        scope: ['profile', 'email'],
        passReqToCallback: true,
      },
      (_req, _accessToken, _refreshToken, profile, done) => {
        // An unverified email is treated as none: it must never auto-link to the
        // account that owns that address.
        const primary = profile.emails?.[0];
        const email =
          primary && primary.verified !== false
            ? primary.value?.trim().toLowerCase() || null
            : null;
        const identity: OAuthIdentity = {
          provider: 'google',
          providerId: profile.id,
          email,
          providerUsername: email,
          firstName: profile.name?.givenName || null,
          lastName: profile.name?.familyName || null,
          avatarUrl: null,
        };
        return done(null, identity as unknown as Express.User);
      },
    ),
  );

  // Serialize only the user ID to the session
  passport.serializeUser((user: any, done) => {
    done(null, user.id);
  });

  // Deserialize by re-querying the database for fresh user data on every request
  passport.deserializeUser(async (id: number, done) => {
    try {
      const user = await userService.findOne({ id } as any, { leagueUsers: true } as any);
      const userOutputDto = plainToInstance(UserOutputDto, user, {
        groups: ['user.full', 'user.private'],
        excludeExtraneousValues: true,
      });
      done(null, userOutputDto);
    } catch (error) {
      // The user is gone (e.g. merged into another account): the request is
      // anonymous rather than a 500.
      if (error instanceof NotFoundError) {
        return done(null, false);
      }
      done(error);
    }
  });
};
