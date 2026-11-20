package com.example.users;

import org.springframework.web.bind.annotation.*;
import org.springframework.web.bind.annotation.RequestMethod;

@RestController
@RequestMapping("/api/users")
public class UserController {

    @GetMapping
    public List<User> list() {
        return service.findAll();
    }

    @GetMapping("/{id}")
    public User get(@PathVariable Long id) {
        return service.find(id);
    }

    @PostMapping(value = "/", consumes = "application/json")
    public User create(@RequestBody User user) {
        return service.save(user);
    }

    @PutMapping(path = {"/{id}", "/{id}/replace"})
    public User update(@PathVariable Long id, @RequestBody User user) {
        return service.save(user);
    }

    @DeleteMapping("/{id}")
    public void delete(@PathVariable Long id) {
        service.delete(id);
    }

    @PatchMapping("/{id}")
    public User patch(@PathVariable Long id) {
        return null;
    }

    @RequestMapping(value = "/search", method = RequestMethod.POST)
    public List<User> search() {
        return null;
    }

    @RequestMapping(path = "/bulk", method = {RequestMethod.PUT, RequestMethod.PATCH})
    public void bulk() {
    }

    @RequestMapping("/any")
    public void any() {
    }

    public void helper() {
    }
}

@Controller
class HealthController {
    @GetMapping("/health")
    public String health() {
        return "ok";
    }
}
