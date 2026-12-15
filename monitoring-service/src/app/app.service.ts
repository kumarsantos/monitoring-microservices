import { Injectable } from '@nestjs/common';

@Injectable()
export class AppService {
  getData(): string {
    return 'Hello world!, Nest JS App Monitoring';
  }
}
