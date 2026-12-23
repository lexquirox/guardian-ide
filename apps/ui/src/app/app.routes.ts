import { inject } from '@angular/core';
import { Routes } from '@angular/router';
import { GuardianClient } from './core/guardian-client';
import { requireSetup } from './core/setup.guard';

// Las rutas del menú coinciden con navigation.items de .guardian/design/design.yaml.
export const routes: Routes = [
  // En el teléfono (PWA en /app/) se entra directo al chat.
  { path: '', pathMatch: 'full', redirectTo: () => (inject(GuardianClient).isRelay ? 'chat' : 'inicio') },
  { path: 'vincular', title: 'Vincular el teléfono · Guardian', loadComponent: () => import('./pages/vincular').then((m) => m.Vincular) },
  { path: 'bienvenida', title: 'Bienvenida · Guardian', loadComponent: () => import('./pages/bienvenida').then((m) => m.Bienvenida) },
  // Crear una app nueva no exige un proyecto abierto (lo crea).
  { path: 'nueva-app', title: 'Crear una app · Guardian', loadComponent: () => import('./pages/nueva-app').then((m) => m.NuevaApp) },
  {
    path: '',
    canActivateChild: [requireSetup],
    children: [
      { path: 'chat', title: 'Chat · Guardian', loadComponent: () => import('./pages/telefono').then((m) => m.Telefono) },
      { path: 'terminal-ia', title: 'Terminal · Guardian', loadComponent: () => import('./pages/terminal-ia').then((m) => m.TerminalIa) },
      { path: 'panel', title: 'Panel · Guardian', loadComponent: () => import('./pages/panel-telefono').then((m) => m.PanelTelefono) },
      { path: 'inicio', title: 'Inicio · Guardian', loadComponent: () => import('./pages/inicio').then((m) => m.Inicio) },
      { path: 'propuestas', title: 'Propuestas · Guardian', loadComponent: () => import('./pages/propuestas').then((m) => m.Propuestas) },
      { path: 'propuestas/:id', title: 'Propuesta · Guardian', loadComponent: () => import('./pages/propuesta-detalle').then((m) => m.PropuestaDetalle) },
      { path: 'nueva', title: 'Conversación y tareas · Guardian', loadComponent: () => import('./pages/nueva').then((m) => m.Nueva) },
      { path: 'historial', title: 'Historial · Guardian', loadComponent: () => import('./pages/historial').then((m) => m.Historial) },
      { path: 'rendimiento', title: 'Rendimiento · Guardian', loadComponent: () => import('./pages/rendimiento').then((m) => m.Rendimiento) },
      { path: 'consumo', title: 'Consumo de IA · Guardian', loadComponent: () => import('./pages/consumo').then((m) => m.Consumo) },
      { path: 'progreso', title: 'Progreso · Guardian', loadComponent: () => import('./pages/progreso').then((m) => m.Progreso) },
      { path: 'automatizacion', title: 'Automatización · Guardian', loadComponent: () => import('./pages/automatizacion').then((m) => m.Automatizacion) },
      { path: 'produccion', title: 'Producción · Guardian', loadComponent: () => import('./pages/produccion').then((m) => m.Produccion) },
      { path: 'despliegue', title: 'Despliegue · Guardian', loadComponent: () => import('./pages/despliegue').then((m) => m.Despliegue) },
      { path: 'arquitectura', title: 'Arquitectura · Guardian', loadComponent: () => import('./pages/arquitectura').then((m) => m.Arquitectura) },
      { path: 'diseno', title: 'Diseño · Guardian', loadComponent: () => import('./pages/diseno').then((m) => m.Diseno) },
      { path: 'adecuacion', title: 'Adecuación · Guardian', loadComponent: () => import('./pages/adecuacion').then((m) => m.Adecuacion) },
      { path: 'archivos', title: 'Archivos · Guardian', loadComponent: () => import('./pages/archivos').then((m) => m.Archivos) },
      { path: 'ejecutar', title: 'Ejecutar · Guardian', loadComponent: () => import('./pages/ejecutar').then((m) => m.Ejecutar) },
      { path: 'conversacion', title: 'Chat · Guardian', loadComponent: () => import('./pages/conversacion').then((m) => m.Conversacion) },
      { path: 'git', title: 'Git · Guardian', loadComponent: () => import('./pages/git').then((m) => m.Git) },
      { path: 'estudio', title: 'Estudio · Guardian', loadComponent: () => import('./pages/estudio').then((m) => m.Estudio) },
      { path: 'seguridad', title: 'Seguridad · Guardian', loadComponent: () => import('./pages/seguridad').then((m) => m.Seguridad) },
      { path: 'auditoria', title: 'Auditoría · Guardian', loadComponent: () => import('./pages/auditoria').then((m) => m.Auditoria) },
      { path: 'pentest', title: 'Pen testing · Guardian', loadComponent: () => import('./pages/pentest').then((m) => m.Pentest) },
      { path: 'skills', title: 'Skills · Guardian', loadComponent: () => import('./pages/skills').then((m) => m.Skills) },
      { path: 'datos', title: 'Datos y API · Guardian', loadComponent: () => import('./pages/datos').then((m) => m.Datos) },
      { path: 'mi-app', title: 'Mi app · Guardian', loadComponent: () => import('./pages/mi-app').then((m) => m.MiApp) },
      { path: 'telefono', title: 'Teléfono · Guardian', loadComponent: () => import('./pages/control-telefono').then((m) => m.ControlTelefono) },
      { path: 'equipo', title: 'Equipo · Guardian', loadComponent: () => import('./pages/equipo').then((m) => m.Equipo) },
      { path: 'ajustes', title: 'Ajustes · Guardian', loadComponent: () => import('./pages/ajustes').then((m) => m.Ajustes) },
    ],
  },
  // La vista previa no exige proyecto (la usan también las ventanas emergentes).
  { path: 'vista-previa', title: 'Vista previa · Guardian', loadComponent: () => import('./pages/vista-previa').then((m) => m.VistaPrevia) },
  { path: '**', redirectTo: 'inicio' },
];
