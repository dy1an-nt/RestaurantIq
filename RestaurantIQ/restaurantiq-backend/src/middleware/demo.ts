import { NextFunction, Request, Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { DEMO_TOKEN, DEMO_USER_ID, isDemoEnabled } from '../services/demo/demoAccount';

const READ_METHODS = new Set(['GET', 'HEAD']);

export const isDemoToken = (token: string): boolean => token === DEMO_TOKEN && isDemoEnabled();

export const isDemoRequest = (req: Request): boolean => req.user?.sub === DEMO_USER_ID;

/**
 * One allowance shared by every demo visitor. The demo needs no account, so it
 * is the only way an anonymous caller can reach a database query, and behind
 * Render's proxy req.ip is not the visitor's own address.
 */
const demoLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 240,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: () => 'demo',
  handler: (_req, res) => {
    res.status(429).json({ data: null, error: 'The demo is busy. Try again in a minute.' });
  },
});

/**
 * Admits a demo request as the demo user, for reads only.
 *
 * Every route that changes data or calls Claude is a POST, PUT, PATCH or DELETE,
 * so refusing those here covers all of them, including routes added later. The
 * one GET that can call Claude is /api/insights, which checks isDemoRequest.
 */
export function admitDemo(req: Request, res: Response, next: NextFunction): void {
  if (!READ_METHODS.has(req.method)) {
    res.status(403).json({
      data: null,
      error: 'The demo is read-only. Create an account to use this with your own restaurant.',
    });
    return;
  }
  req.user = { sub: DEMO_USER_ID };
  void demoLimiter(req, res, next);
}
