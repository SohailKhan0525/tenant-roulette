<?php
declare(strict_types=1);
require $argv[1].'/app/common.php';
use Kanboard\Core\Security\Role;
$titles = json_decode(file_get_contents('php://stdin'),true,512,JSON_THROW_ON_ERROR);
$out = [];
foreach (['alpha','beta'] as $name) {
  $password = bin2hex(random_bytes(18));
  $id = $container['userModel']->create(['username'=>$name,'password'=>$password,'role'=>Role::APP_USER]);
  if (!$id) throw new RuntimeException('test user not created');
  $project = $container['projectModel']->create(['name'=>'project-'.$name,'is_private'=>1],(int)$id,true);
  if (!$project) throw new RuntimeException('test project not created');
  $task = $container['taskCreationModel']->create(['title'=>$titles[$name],'project_id'=>$project,'owner_id'=>$id,'creator_id'=>$id]);
  if (!$task) throw new RuntimeException('test task not created');
  $out[$name] = ['user'=>(int)$id,'project'=>(int)$project,'task'=>(int)$task,'password'=>$password];
}
echo json_encode($out,JSON_THROW_ON_ERROR);
