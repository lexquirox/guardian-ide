export class LimitsService {
  canTransact(dailyTotal: number, amount: number, planLimit: number): boolean {
    return dailyTotal + amount <= planLimit;
  }
}
