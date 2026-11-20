// NestJS routes fixture (CALLG-004): @Controller class prefixes combined with
// @Get / @Post / ... method decorators.
import { Controller, Get, Post, Put, Delete, Body, Param, HttpCode } from '@nestjs/common';

@Controller('users')
export class UsersController {
  constructor(private readonly service: UsersService) {}

  @Get()
  findAll() {
    return this.service.findAll();
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.service.findOne(id);
  }

  @Post()
  @HttpCode(201)
  create(@Body() dto: CreateUserDto) {
    return this.service.create(dto);
  }

  helper() {
    return 1;
  }
}

@Controller({ path: '/admin/' })
class AdminController {
  @Put('settings')
  update() {}

  @Delete(['cache', 'sessions'])
  clear() {}
}

@Controller()
export class RootController {
  @Get('/')
  root() {}
}
