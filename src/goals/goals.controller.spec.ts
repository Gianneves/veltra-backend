import type { Request } from 'express';
import { GoalsController } from './goals.controller';

describe('GoalsController', () => {
  it('resolve o usuário e delega POST /goals/assessment ao service', async () => {
    const goalsService = {
      assess: jest.fn(() => Promise.resolve({ coachAvailable: true })),
    };
    const sessionService = {
      resolveUserId: jest.fn(() => Promise.resolve('user-1')),
    };
    const controller = new GoalsController(
      goalsService as never,
      sessionService as never,
    );
    const request = {} as Request;
    const dto = {
      title: 'Meta',
      targetDistance: 10000,
      targetDate: '2026-12-20T12:00:00.000Z',
      discipline: 'Rua',
      threeKmTime: 1200,
    };

    const result = await controller.assess(dto, request);

    expect(sessionService.resolveUserId).toHaveBeenCalledWith(request);
    expect(goalsService.assess).toHaveBeenCalledWith('user-1', dto);
    expect(result).toEqual({ coachAvailable: true });
  });

  it('resolve o usuário e delega POST /goals/:id/retry', async () => {
    const goalsService = {
      retry: jest.fn(() => Promise.resolve({ id: 'goal-1', status: 'active' })),
    };
    const sessionService = {
      resolveUserId: jest.fn(() => Promise.resolve('user-1')),
    };
    const controller = new GoalsController(
      goalsService as never,
      sessionService as never,
    );
    const request = {} as Request;

    const result = await controller.retry('goal-1', request);

    expect(sessionService.resolveUserId).toHaveBeenCalledWith(request);
    expect(goalsService.retry).toHaveBeenCalledWith('goal-1', 'user-1');
    expect(result).toEqual({ id: 'goal-1', status: 'active' });
  });
});
