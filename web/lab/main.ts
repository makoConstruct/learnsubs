import { mount } from 'svelte';
import '../src/app.css';
import Lab from '../src/lib/experiments/Lab.svelte';
mount(Lab, { target: document.getElementById('app')! });
